package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/charactercatalog"
	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/connectionshttp"
	"github.com/johnjallday/ori-agent/internal/filejanitor"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderagenthttp"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/foldermap"
	"github.com/johnjallday/ori-agent/internal/foldersetup"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/platform"
	"github.com/johnjallday/ori-agent/internal/pluginworkspace"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/secondbrain"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// folderReviewProtectedRoots supplies the same policy to the initial look and
// its later review. Folder selections use physical paths; a configured guard
// may instead use an alias (for example /var on macOS). Keep both spellings.
func (b *ServerBuilder) folderReviewProtectedRoots() []string {
	roots := []string{config.DefaultDataDir(), resolveWorkspaceRoot(b.configManager)}
	for _, root := range roots {
		if resolved, err := filepath.EvalSymlinks(root); err == nil && resolved != root {
			roots = append(roots, resolved)
		}
	}
	return roots
}

// wireFolderAgent builds "Hire an agent for <folder>" over the folder
// digest's chooser (picker, chips, typed-path tokens), the ordinary anchored
// creation pipeline, and the workspace store. Every dependency that a later
// phase wires is looked up at call time.
func (b *ServerBuilder) wireFolderAgent() {
	if b == nil || b.workspaceStore == nil || b.workspaceFileStore == nil || b.personalAssistantFolderDigest == nil {
		return
	}
	store := folderagent.NewStore(b.workspaceFileStore.GetFolderPath)
	// A folder agent that is set up or kept frees its workspace's held welcome:
	// wake the welcome worker now instead of at its next check (it reads the
	// workspace updates service when called; none yet is fine).
	store.OnWelcomeRelease(func(string) { b.notifyWorkspaceWelcomeReady(context.Background(), "") })
	service := folderagent.NewService(folderagent.Deps{
		HomeFirst: true,
		AssignedRoot: func(ctx context.Context, owner, id, agent, link string) (string, string, bool) {
			if b.sessionHandler == nil {
				return "", "", false
			}
			return b.sessionHandler.AssignedLookRoot(ctx, owner, id, agent, link)
		},
		EverydayListing: func(owner, id string) (folderagent.EverydayLook, bool) {
			if b.sessionHandler == nil {
				return folderagent.EverydayLook{}, false
			}
			return b.sessionHandler.EverydayListing(owner, id)
		},
		LinkedLead:   b.linkedLookLead,
		LinkedFolder: b.linkedLookFolder,
		LinkedLinks:  b.linkedLookLinks,
		SeparateLinkConsent: func(owner, id string) bool {
			ws := b.linkedLookWorkspace(owner, id)
			return ws == nil || sessionhttp.SeparateFirstLook(ws)
		},
		CanSuggestDownloads: func(id, link string) bool { return b.workspaceHandler.CanSuggestDownloads(id, link) },
		Places:              folderAgentPlaces{builder: b},
		OpenTicket: func(id string) (string, bool, bool) {
			ws, err := b.workspaceStore.Get(id)
			if err != nil {
				return "", false, false
			}
			return workspace.OpenTicket(ws)
		},
		GroupAllowed: func(id string) bool {
			store, ok := b.workspaceStore.(workspace.PromoteStore)
			return !ok || workspace.CanBecomeGroup(store, id)
		},
		ReleasedAdviceReceipt: func(ctx context.Context, owner, id, agent, link string) bool {
			return b.sessionHandler != nil && b.sessionHandler.ReleasedDocumentsAdviceReceipt(ctx, owner, id, agent, link)
		},
		Store:                  store,
		Folders:                b.personalAssistantFolderDigest,
		Workspaces:             folderAgentWorkspaces{builder: b},
		Tickets:                folderAgentTickets{store: b.workspaceStore},
		Pins:                   folderAgentPins{store: b.workspaceStore},
		Turns:                  folderAgentTurns{builder: b},
		Matches:                folderAgentMatches{builder: b},
		Rules:                  workspace.NewMemoryStore(b.workspaceFileStore),
		Memory:                 folderAgentMemory{store: workspace.NewMemoryStore(b.workspaceFileStore)},
		Setups:                 folderAgentSetups{builder: b},
		Hiring:                 folderAgentHiring{builder: b},
		Homes:                  folderAgentHomes{builder: b},
		Songs:                  newFolderAgentSongs(b),
		Reports:                newFolderAgentReports(b.sessionStore),
		OnReported:             b.completeFolderAgentMissions,
		ReviewActionIdentities: b.documentsActionIdentities,
		MatchFiling:            b.fileJanitorService.MatchDocumentsSelection,
		PreviewFiling:          b.fileJanitorService.PreviewDocumentsFiling,
		FileFiling:             b.fileJanitorService.FileDocumentsSelection,
		UndoFiling:             b.fileJanitorService.UndoFiling,
		UndoFilingFile:         b.fileJanitorService.UndoPlacedFile,
		FilingStanding:         b.fileJanitorService.DocumentsFilingStanding,
		StationAvailable:       b.fileJanitorService.StationAvailable,
		GuidedStation: func(owner, id string) (filejanitor.StationLook, bool) {
			if b.sessionHandler == nil {
				return filejanitor.StationLook{}, false
			}
			return b.sessionHandler.GuidedStation(owner, id)
		},
		StationAnchor:   b.hiredStationAnchor,
		InboxStation:    b.inboxStation,
		DocumentsAccess: b.documentsOrganizationAccess,
		StationPlacements: func(owner, id string, names []string) (map[string]string, bool) {
			if b.fileJanitorService == nil {
				return nil, false
			}
			return b.fileJanitorService.DocumentPlacementMatches(owner, id, names)
		},
		SavedFilingAccess: func(owner, id, agent, link string) (folderagent.DocumentsAccess, error) {
			if b.sessionHandler == nil {
				return folderagent.DocumentsAccess{}, folderagent.ErrUnavailable
			}
			return b.sessionHandler.GuidedFilingAccess(owner, id, agent, link)
		},
		ReviewOpen:         platform.OpenReviewDocument,
		OrganizationMemory: workspace.NewMemoryStore(b.workspaceFileStore),
		DocumentsProtected: b.folderReviewProtectedRoots,
		ReviewModel:        b.documentsReviewModel,
		AskDocumentsNames:  b.askDocumentsNames,
		DocumentsNotebook: func(ctx context.Context, owner, hq string, fn func(secondbrain.Source, string) error) error {
			return b.personalAssistantSecondBrain.WithDocumentsNotebook(ctx, owner, hq, fn)
		},
		DocumentsSetup: func(ctx context.Context, owner, hq, root, proposal, ref string, confirm bool) (personalassistant.DocumentsSetupView, error) {
			return b.personalAssistantSecondBrain.DocumentsSetup(ctx, owner, hq, root, proposal, ref, confirm)
		},
		DocumentsScope: func(ctx context.Context, owner string) (folderagent.DocumentsScope, error) {
			scope := folderagent.DocumentsScope{Protected: b.folderReviewProtectedRoots()}
			source, connected, setup, err := b.personalAssistantSecondBrain.DocumentsNotesState(ctx, owner)
			scope.Setup = setup
			if connected {
				scope.Notebook = source.Path
				if writer, err := secondbrain.NewWriter(&source); err == nil && source.FillIn.Allowed() {
					_, _, err = writer.ReviewProject("Review")
					scope.Writable = err == nil
				}
			}
			return scope, err
		},
		ActiveHQ: func(ctx context.Context, owner string) string {
			if b.personalAssistantService != nil {
				p, err := b.personalAssistantService.Get(ctx, owner)
				if err == nil && p != nil && p.State == personalassistant.APIStateActive && p.Availability.PersonalHQ.Available && p.Availability.AgentInstance.Available {
					return p.HQWorkspaceID
				}
			}
			return ""
		},
		FilingPermission: func(workspaceID string) (bool, error) {
			if b.fileJanitorService == nil {
				return false, folderagent.ErrUnavailable
			}
			return b.fileJanitorService.HasSetupPermission(workspaceID)
		},
	})
	b.folderAgentService = service
	if b.chatHandler != nil {
		b.chatHandler.SetDocumentsContext(service.DocumentsChatContext)
	}
	if b.sessionHandler != nil {
		b.sessionHandler.SetFolderManagerService(service)
		// A hire's look request is honoured only from Ori's own page: the same
		// check Look around makes (hire-starts-look).
		b.sessionHandler.SetHireLookCheck(func(r *http.Request) bool {
			return connectionshttp.NewOriginGuard().Check(r) == nil
		})
		if b.fileJanitorService != nil {
			b.sessionHandler.SetGuidedFilingRoot(b.fileJanitorService.StoredManagedRoot)
		}
	}
	b.folderAgentHandler = folderagenthttp.New(service, func(ctx context.Context) (string, error) {
		if b.userProvider == nil {
			return "", errors.New("no user provider")
		}
		return b.userProvider.CurrentUserID(ctx)
	})
	choices := &musicHomeChoices{b: b}
	b.folderAgentHandler.SetHomeChoices(choices)
	if b.sessionHandler != nil && b.personalAssistantFolderDigest != nil {
		choices.fallback = b.personalAssistantFolderDigest
		b.sessionHandler.SetAssistantLibraryPortfolioResolver(choices)
	}
	if closed := service.SweepInterrupted(); closed > 0 {
		logger.Info("Closed interrupted folder agent looks", logger.Fields{"count": closed})
	}
}

func (b *ServerBuilder) inboxStation(owner, id string) (folderagent.InboxStation, bool) {
	var no folderagent.InboxStation
	// Reviewed creation provenance lives in the folder mirror; the primary
	// workspace row still independently verifies live owner, lead and anchor.
	ws, err := b.workspaceFileStore.Get(id)
	if err != nil || ws == nil || ws.OwnerUserID != owner {
		return no, false
	}
	prov := ws.GetTemplateProvenance()
	if prov == nil || prov.AssistantSetup == nil {
		return no, false
	}
	m := prov.AssistantSetup
	name := ws.EntryAgentName()
	a, ok := b.hiredStationAnchor(owner, id, name)
	if !ok || m.InboxHireLeadID != a.LeadID || m.FolderReferenceID != a.Reference {
		return no, false
	}
	return folderagent.InboxStation{Anchor: a, Manager: name, WorkspaceName: ws.Name, Route: "/workspaces/" + ws.FolderSlug, Operation: m.OperationID, Witness: m.InboxWitness, Pile: m.InboxPile}, true
}

func (b *ServerBuilder) hiredStationAnchor(owner, id, name string) (folderagent.StationAnchor, bool) {
	var no folderagent.StationAnchor
	ws, err := b.workspaceStore.Get(id)
	if err != nil || ws == nil || ws.OwnerUserID != owner || owner == "" || ws.GetStatus() != workspace.StatusActive || ws.Kind == "group" || ws.GetAssistantProgramState() != nil || !ws.IsAnchored() || ws.EntryAgentName() != name {
		return no, false
	}
	lead, ok := ws.FindUniqueAgentInstance(name, "")
	if !ok || lead.ID == "" {
		return no, false
	}
	ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID())
	if err != nil || ref == nil || ref.Purpose != "" || !filepath.IsAbs(ref.Path) {
		return no, false
	}
	return folderagent.StationAnchor{Root: ref.Path, Reference: ref.ID, LeadID: lead.ID}, true
}

// folderAgentTodayItems turns folder records into Today items: a look under
// Working on, a report (or a failed look) under Needs you, a finished setup
// under the folder results.
func (b *ServerBuilder) folderAgentTodayItems(ctx context.Context, userID string) (needs, working, done []personalassistant.TodayItem) {
	if b == nil || b.folderAgentService == nil {
		return nil, nil, nil
	}
	for _, view := range b.folderAgentService.List(ctx, userID) {
		item := personalassistant.TodayItem{
			ID: "folder-agent-" + view.WorkspaceID, Route: view.Route, Attribution: view.AgentName,
			Workspace: view.WorkspaceName, SourceAt: view.UpdatedAt, FolderAgent: view,
		}
		item.Ref.WorkspaceID, item.Ref.EntityType, item.Ref.EntityID = view.WorkspaceID, "workspace", view.WorkspaceID
		switch view.State {
		case folderagent.StateLooking, folderagent.StateSettingUp:
			item.Kind, item.State, item.Title = "folder_agent_look", "working", view.AgentName+" is looking around "+view.FolderName
			item.Detail = view.ProgressLine
			if view.State == folderagent.StateSettingUp {
				item.Title, item.Detail = "Setting up "+view.WorkspaceName, "Working through the plan you confirmed"
			}
			working = append(working, item)
		case folderagent.StateReported:
			item.Kind, item.State, item.Title = "folder_agent_report", "finished", view.AgentName+" looked around "+view.FolderName
			if view.LookedIn != "" {
				// Carried over from another workspace's look: never says this
				// lead looked (linked-folder-becomes-place PRD 28).
				item.Title = view.LookedIn
			}
			item.Detail, item.Actions = view.FactsLine, view.Actions
			needs = append(needs, item)
		case folderagent.StateFailed:
			item.Kind, item.State, item.Title = "folder_agent_report", "failed", view.AgentName+" could not finish looking around "+view.FolderName
			item.Detail, item.Actions = view.Failure, view.Actions
			needs = append(needs, item)
		case folderagent.StateSetUp:
			if view.Setup != nil && view.Setup.Status == personalassistant.FolderSetupStopped {
				item.Kind, item.State, item.Title = "folder_agent_report", "stopped", "Setting up "+view.WorkspaceName+" stopped"
				item.Detail, item.Actions = "A step did not finish. Retry carries on from there.", view.Actions
				needs = append(needs, item)
				continue
			}
			if view.Setup != nil && time.Since(view.Setup.FinishedAt) < 7*24*time.Hour {
				item.Kind, item.State, item.Title = "folder_agent_report", "done", folderAgentCompletedTitle(view)
				item.Detail = view.StageLine
				done = append(done, item)
			}
		}
	}
	return needs, working, done
}

func folderAgentCompletedTitle(view folderagent.View) string {
	if view.FilingPermissionRequired {
		return view.AgentName + " is hired. One step left: allow filing."
	}
	return view.WorkspaceName + " is set up"
}

// folderAgentHomes resolves the workspace page a folder was fed from to the
// reviewed Home provider it is a Home of: one of the owner's own groups, not
// trashed or missing, carrying a Home provider the reviewed list knows.
type folderAgentHomes struct{ builder *ServerBuilder }

func (h folderAgentHomes) HomeProviderOf(_ context.Context, userID, workspaceID string) string {
	b := h.builder
	if b == nil || b.workspaceStore == nil {
		return ""
	}
	ws, err := b.workspaceStore.Get(workspaceID)
	if err != nil || ws == nil || ws.Kind != "group" || ws.OwnerUserID != userID {
		return ""
	}
	if status := ws.GetStatus(); status == workspace.StatusTrashed || status == workspace.StatusMissing {
		return ""
	}
	state := ws.GetAssistantProgramState()
	if state == nil || state.HomeProvider == nil {
		return ""
	}
	provider, ok := reviewedintegration.HomeProviderFor(state.HomeProvider.PluginID)
	if !ok || (state.Key.ProgramID != "" && provider.ProgramID != state.Key.ProgramID) {
		return ""
	}
	return provider.Key
}

func (h folderAgentHomes) WritableMapFeedProvider(owner, id string) string {
	b := h.builder
	if b == nil || b.workspaceStore == nil || b.sessionHandler == nil {
		return ""
	}
	home, err := b.workspaceStore.Get(id)
	if err != nil || home == nil || home.ID != id {
		return ""
	}
	return b.sessionHandler.MapFeedProvider(owner, home)
}

type folderAgentWorkspaces struct{ builder *ServerBuilder }

func (w folderAgentWorkspaces) CreateAnchored(ctx context.Context, req folderagent.CreateRequest) (folderagent.Created, error) {
	b := w.builder
	if b.sessionHandler == nil {
		return folderagent.Created{}, folderagent.ErrUnavailable
	}
	created, err := b.sessionHandler.CreateFolderAgentWorkspace(ctx, sessionhttp.FolderAgentWorkspaceRequest{
		Name: req.Name, AnchorPath: req.AnchorPath, Mission: req.Mission, AgentName: req.AgentName, ParentID: req.ParentID,
		BindExisting: req.BindExisting, Provider: req.Provider, Model: req.Model, Mandate: req.Mandate,
		Character: req.Character, CharacterVersion: req.CharacterVersion,
	})
	var refusal *sessionhttp.FolderAgentRefusal
	if errors.As(err, &refusal) {
		out := &folderagent.Refusal{Code: refusal.Code, Message: refusal.Message, Status: refusal.Status}
		if refusal.Duplicate != nil {
			out.Duplicate = &folderagent.WorkspaceRef{ID: refusal.Duplicate.WorkspaceID, Name: refusal.Duplicate.Name, Route: workspaceRoute(refusal.Duplicate.Slug)}
		}
		return folderagent.Created{}, out
	}
	if err != nil {
		return folderagent.Created{}, err
	}
	out := folderagent.Created{ID: created.ID, Name: created.Name, Slug: created.Slug, AgentName: created.AgentName}
	if created.Nested != nil {
		out.Nested = &folderagent.WorkspaceRef{ID: created.Nested.WorkspaceID, Name: created.Nested.Name, Route: workspaceRoute(created.Nested.Slug)}
	}
	return out, nil
}

func (w folderAgentWorkspaces) NameTaken(ctx context.Context, name string) bool {
	return w.builder.sessionHandler != nil && w.builder.sessionHandler.WorkspaceNameTaken(ctx, name)
}

// AnchorRoot reads the anchored folder from the workspace's own directory
// reference; the folder record never holds it.
func (w folderAgentWorkspaces) AnchorRoot(workspaceID string) (string, error) {
	ws, err := w.builder.workspaceStore.Get(workspaceID)
	if err != nil || ws == nil {
		return "", fmt.Errorf("workspace %s is unavailable", workspaceID)
	}
	if ws.GetStatus() == workspace.StatusTrashed {
		return "", errors.New("the workspace is in the trash")
	}
	anchorID := ws.AnchorDirectoryReferenceID()
	for _, ref := range ws.DirectoryReferences {
		if ref.ID == anchorID && anchorID != "" {
			return ref.Path, nil
		}
	}
	return "", errors.New("the workspace has no anchored folder")
}

func (w folderAgentWorkspaces) IDs() ([]string, error) { return w.builder.workspaceStore.List() }

func (w folderAgentWorkspaces) Exists(workspaceID string) bool {
	ws, err := w.builder.workspaceStore.Get(workspaceID)
	return err == nil && ws != nil && ws.GetStatus() != workspace.StatusTrashed
}

func (w folderAgentWorkspaces) Route(workspaceID string) string {
	ws, err := w.builder.workspaceStore.Get(workspaceID)
	if err != nil || ws == nil {
		return ""
	}
	return workspaceRoute(ws.FolderSlug)
}

// AnchorOwners finds the workspaces (other than exclude) anchored to exactly
// one of folders, from each workspace's own anchor reference.
func (w folderAgentWorkspaces) AnchorOwners(folders []string, exclude string) map[string]folderagent.WorkspaceRef {
	want := make(map[string]bool, len(folders))
	for _, folder := range folders {
		want[filepath.Clean(folder)] = true
	}
	out := map[string]folderagent.WorkspaceRef{}
	ids, err := w.builder.workspaceStore.List()
	if err != nil {
		return out
	}
	for _, id := range ids {
		if id == exclude {
			continue
		}
		ws, err := w.builder.workspaceStore.Get(id)
		if err != nil || ws == nil || ws.GetStatus() == workspace.StatusTrashed {
			continue
		}
		anchorID := ws.AnchorDirectoryReferenceID()
		for _, ref := range ws.DirectoryReferences {
			if anchorID != "" && ref.ID == anchorID && want[filepath.Clean(ref.Path)] {
				out[filepath.Clean(ref.Path)] = folderagent.WorkspaceRef{ID: ws.ID, Name: ws.Name, Route: workspaceRoute(ws.FolderSlug)}
			}
		}
	}
	return out
}

// SetGoal replaces the workspace goal with the suggested goal the owner kept.
func (w folderAgentWorkspaces) SetGoal(workspaceID, goal string) error {
	return w.builder.workspaceStore.Update(workspaceID, func(ws *workspace.Workspace) error {
		ws.Mission = goal
		return nil
	})
}

// Goal is the workspace goal, "" when it has none or cannot be read.
func (w folderAgentWorkspaces) Goal(workspaceID string) string {
	ws, err := w.builder.workspaceStore.Get(workspaceID)
	if err != nil || ws == nil {
		return ""
	}
	return ws.Mission
}

// folderAgentHiring is the card's Hire section: the models a new agent can
// have and the owner's own agents to reuse. Only tool-capable providers are
// offered (the look calls tools). Cloud and CLI providers are registered only
// with credentials, so they can run; local servers are always registered
// whether or not they run, so a local model is offered only when the system
// model is on that server. The system model comes first.
type folderAgentHiring struct{ builder *ServerBuilder }

const folderAgentHireModelsMax = 20

// datedModelAlias matches a pinned snapshot ("…-20251101"): the undated name
// beside it is the one to offer.
var datedModelAlias = regexp.MustCompile(`-\d{8}$`)

func (h folderAgentHiring) Models(context.Context) []folderagent.HireModel {
	b := h.builder
	if b.llmFactory == nil {
		return nil
	}
	var out []folderagent.HireModel
	seen := map[string]bool{}
	add := func(provider, model string, isDefault bool) {
		key := strings.ToLower(provider + "\x00" + model)
		if provider == "" || model == "" || seen[key] || len(out) >= folderAgentHireModelsMax {
			return
		}
		seen[key] = true
		out = append(out, folderagent.HireModel{Provider: provider, Model: model, Label: model + " (" + provider + ")", Default: isDefault})
	}
	providers := b.llmFactory.ListProviders()
	sort.Slice(providers, func(i, j int) bool { return providers[i].Name < providers[j].Name })
	toolCapable := map[string]bool{}
	for _, p := range providers {
		toolCapable[strings.ToLower(p.Name)] = p.Capabilities.SupportsTools
	}
	systemProvider := ""
	if b.configManager != nil && b.configManager.IsSystemModelConfigured() {
		provider, model := b.configManager.GetSystemModel()
		systemProvider = strings.ToLower(provider)
		if toolCapable[systemProvider] {
			add(systemProvider, model, true)
		}
	}
	for _, p := range providers {
		if !p.Capabilities.SupportsTools || (p.Type == llm.ProviderTypeLocal && strings.ToLower(p.Name) != systemProvider) {
			continue
		}
		for _, model := range p.Models {
			if datedModelAlias.MatchString(model) {
				continue
			}
			add(strings.ToLower(p.Name), model, false)
		}
	}
	return out
}

// Agents is the owner's own agents: the built-in assistant and agents that
// only a workspace holds are never offered.
func (h folderAgentHiring) Agents(_ context.Context, userID string) []folderagent.HireAgent {
	st := h.builder.st
	if st == nil {
		return nil
	}
	root, hasRoot := st.(interface{ RootAgentFolder(string) (string, bool) })
	runs := map[string][]string{}
	if workspaces := h.builder.workspaceStore; workspaces != nil {
		ids, _ := workspaces.List()
		for _, id := range ids {
			ws, err := workspaces.Get(id)
			if err != nil || ws == nil || ws.GetStatus() == workspace.StatusTrashed ||
				(ws.OwnerUserID != "" && ws.OwnerUserID != userID) {
				continue
			}
			key := strings.ToLower(ws.EntryAgentName())
			if key != "" {
				runs[key] = append(runs[key], ws.Name)
			}
		}
	}
	var out []folderagent.HireAgent
	for _, name := range st.ListAgents() {
		if hasRoot {
			if _, ok := root.RootAgentFolder(name); !ok {
				continue
			}
		}
		agent, ok := st.GetAgent(name)
		if !ok || agent == nil {
			continue
		}
		// The personal assistant's own profile keeps its job; it is never a
		// folder's agent.
		if agent.Metadata != nil && personalassistant.ProfileProvenanceFromTags(name, agent.Metadata.Tags).AssistantID != "" {
			continue
		}
		names := runs[strings.ToLower(name)]
		sort.Slice(names, func(i, j int) bool { return strings.ToLower(names[i]) < strings.ToLower(names[j]) })
		running := ""
		if len(names) > 0 {
			running = names[0]
			if len(names) > 1 {
				running += fmt.Sprintf(" and %d more", len(names)-1)
			}
		}
		out = append(out, folderagent.HireAgent{Name: name, Model: agent.Settings.Model, Runs: running})
	}
	sort.SliceStable(out, func(i, j int) bool {
		if (out[i].Runs == "") != (out[j].Runs == "") {
			return out[i].Runs == ""
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out
}

// Character prefers an underused face before the folder's own affinity. An
// inactive saved character is not a face that an agent currently wears.
func (h folderAgentHiring) Character(_ context.Context, _ string, policy folderlook.RootPolicy) string {
	catalog, err := charactercatalog.Load()
	if err != nil {
		return ""
	}
	choices := suggestFolderAgentCharacters(catalog, h.characterCounts(), 1, folderagent.PreferredCharacter(policy))
	if len(choices) == 0 {
		return ""
	}
	return choices[0]
}

func (h folderAgentHiring) characterCounts() map[string]int {
	counts := map[string]int{}
	// Count faces across the visible roster, not just agents offered for reuse.
	// A personal assistant profile keeps its job, but still wears its face.
	if h.builder == nil {
		return counts
	}
	if st := h.builder.st; st != nil {
		for _, name := range st.ListAgents() {
			ag, ok := st.GetAgent(name)
			if ok && ag != nil && ag.Appearance != nil && ag.Appearance.Mode == types.AppearanceModeCharacter {
				counts[ag.Appearance.CharacterCatalogID()]++
			}
		}
	}
	return counts
}

// suggestFolderAgentCharacters uses catalog order as its stable tie-break,
// with the folder hire's optional affinity first among equally worn faces.
func suggestFolderAgentCharacters(catalog *charactercatalog.Catalog, counts map[string]int, count int, preferred string) []string {
	if catalog == nil || count <= 0 {
		return nil
	}
	var out []string
	used := map[string]bool{}
	for len(out) < count {
		best, least := "", int(^uint(0)>>1)
		for _, ch := range catalog.Working() {
			id := string(ch.ID)
			if !used[id] && (counts[id] < least || (counts[id] == least && id == preferred)) {
				best, least = id, counts[id]
			}
		}
		if best == "" {
			break
		}
		used[best] = true
		out = append(out, best)
	}
	return out
}

func (s folderAgentSetups) HomeHireCharacters(count int) []string {
	catalog, err := charactercatalog.Load()
	if err != nil {
		return nil
	}
	return suggestFolderAgentCharacters(catalog, folderAgentHiring(s).characterCounts(), count, "")
}

func (h folderAgentHiring) AgentExists(name string) bool {
	st := h.builder.st
	if st == nil {
		return false
	}
	if _, ok := st.GetAgent(name); ok {
		return true
	}
	for _, existing := range st.ListAgents() {
		if strings.EqualFold(existing, name) {
			return true
		}
	}
	return false
}

// folderAgentTurns resolves the folder agent's model the way the Library
// Manager's turn does: the agent's own provider and model in this workspace,
// tool-capable, or no model at all.
type folderAgentTurns struct{ builder *ServerBuilder }

func (t folderAgentTurns) TokenBudget() int {
	if t.builder.configManager == nil {
		return 0
	}
	return t.builder.configManager.GetFirstLookTokenBudget()
}

// folderAgentMemory keeps one "What this folder is" entry per workspace: a
// later look replaces the earlier entry with a first-look provenance.
type folderAgentMemory struct{ store *workspace.MemoryStore }

func (m folderAgentMemory) Remember(workspaceID, text, provenance string) error {
	clean, err := workspace.ValidateMemoryText(text)
	if err != nil {
		return err
	}
	doc, err := m.store.Read(workspaceID)
	if err != nil {
		return err
	}
	for _, entry := range doc.Entries() {
		if strings.HasPrefix(entry.Provenance, folderlook.SourceFirstLookModel) && strings.HasPrefix(entry.Text, folderagent.MemoryTitle) {
			if _, err := m.store.RemoveByProvenance(workspaceID, entry.Provenance); err != nil && !errors.Is(err, workspace.ErrMemoryEntryNotFound) {
				return err
			}
		}
	}
	return m.store.Append(workspaceID, workspace.MemoryEntry{
		Type: workspace.MemoryTypeFact, Date: time.Now().Format("2006-01-02"), Provenance: provenance, Text: clean,
	})
}

// RememberLinked writes one linked folder's "What <folder> is" entry,
// replacing the entries earlier set-ups of the same link left (found by the
// link in their provenance) and no other: not another link's, not the fed
// folder's "What this folder is" (hire-starts-look PRD 40, 44).
func (m folderAgentMemory) RememberLinked(workspaceID, link, text, provenance string) error {
	clean, err := workspace.ValidateMemoryText(text)
	if err != nil {
		return err
	}
	prefix := folderagent.LinkedMemoryPrefix(link)
	if link == "" || !strings.HasPrefix(provenance, prefix) {
		return errors.New("a linked folder's memory entry must name its link")
	}
	doc, err := m.store.Read(workspaceID)
	if err != nil {
		return err
	}
	for _, entry := range doc.Entries() {
		if strings.HasPrefix(entry.Provenance, prefix) {
			if _, err := m.store.RemoveByProvenance(workspaceID, entry.Provenance); err != nil && !errors.Is(err, workspace.ErrMemoryEntryNotFound) {
				return err
			}
		}
	}
	return m.store.Append(workspaceID, workspace.MemoryEntry{
		Type: workspace.MemoryTypeFact, Date: time.Now().Format("2006-01-02"), Provenance: provenance, Text: clean,
	})
}

func workspaceRoute(slug string) string {
	if strings.TrimSpace(slug) == "" {
		return ""
	}
	return "/workspaces/" + slug
}

// folderAgentLookContextKey marks the host-owned first ticket. The executor
// only runs assigned tickets, so an in-progress host ticket is never picked
// up by the agent's task loop.
const folderAgentLookContextKey = "folder_agent_look"

type folderAgentTickets struct{ store workspace.Store }

func (t folderAgentTickets) Open(workspaceID, title, agentName string) (string, error) {
	var id string
	err := t.store.Update(workspaceID, func(ws *workspace.Workspace) error {
		now := time.Now()
		task := workspace.Task{
			From: "Ori", To: agentName, Description: title, Status: workspace.TaskStatusInProgress,
			Details:   "Ori walks the folder (names, kinds, sizes and dates only) and reports what it found. Nothing is read, moved or installed.",
			Context:   map[string]any{folderAgentLookContextKey: true},
			CreatedAt: now, StartedAt: &now,
		}
		if err := ws.AddTask(task); err != nil {
			return err
		}
		id = ws.Tasks[len(ws.Tasks)-1].ID
		return nil
	})
	return id, err
}

func (t folderAgentTickets) Finish(workspaceID, ticketID, result string, failed bool) error {
	return t.store.Update(workspaceID, func(ws *workspace.Workspace) error {
		task, err := ws.GetTask(ticketID)
		if err != nil || task == nil {
			return err
		}
		updated := *task
		next := workspace.TaskStatusCompleted
		if failed {
			next = workspace.TaskStatusFailed
			updated.Error = result
		} else {
			updated.Result = result
		}
		if updated.Status != workspace.TaskStatusInProgress {
			// A later look re-opens the same ticket's result.
			updated.Status = workspace.TaskStatusInProgress
		}
		if err := updated.SetStatus(next); err != nil {
			return err
		}
		now := time.Now()
		updated.CompletedAt = &now
		return ws.UpdateTask(updated)
	})
}

// CreateBacklog adds the agent's suggested first ticket as a Ready ticket
// assigned to the folder's agent. The executor runs only assigned tickets, so
// it waits for the owner's Start this.
func (t folderAgentTickets) CreateBacklog(workspaceID, title, details, agentName string) (string, error) {
	var id string
	err := t.store.Update(workspaceID, func(ws *workspace.Workspace) error {
		task := workspace.Task{
			From: agentName, To: agentName, Description: title, Details: details, Status: workspace.TaskStatusPending,
			Context: map[string]any{folderAgentLookContextKey + "_next": true}, CreatedAt: time.Now(),
		}
		if err := ws.AddTask(task); err != nil {
			return err
		}
		id = ws.Tasks[len(ws.Tasks)-1].ID
		return nil
	})
	return id, err
}

// Start is the owner's confirmed start: the Ready ticket is assigned and the
// executor picks it up.
func (t folderAgentTickets) Start(workspaceID, ticketID string) error {
	return t.store.Update(workspaceID, func(ws *workspace.Workspace) error {
		task, err := ws.GetTask(ticketID)
		if err != nil || task == nil {
			return fmt.Errorf("the ticket is no longer here")
		}
		updated := *task
		if err := updated.SetStatus(workspace.TaskStatusAssigned); err != nil {
			return err
		}
		return ws.UpdateTask(updated)
	})
}

type folderAgentSetups struct{ builder *ServerBuilder }

// HomeHireModel is the model the Home step's hires would run on, worded as the
// Hire step words one: "<model> (<provider>)", the provider alone when the
// system has no model named, and "" when no system model can run (the run then
// stops and asks for one). Staffing gives every hire the system model, so this
// reads the same place it does. It only reads settings and the provider
// registry: no network, and nothing that can flap between two cards drawn
// moments apart (a model listing is not consulted).
func (s folderAgentSetups) HomeHireModel() string {
	b := s.builder
	if b == nil || b.llmFactory == nil {
		return ""
	}
	provider, model := b.systemModel()
	provider = strings.ToLower(strings.TrimSpace(provider))
	model = strings.TrimSpace(model)
	if provider == "" || !b.llmFactory.HasProvider(provider) {
		return ""
	}
	if model == "" {
		return provider
	}
	return model + " (" + provider + ")"
}

func (s folderAgentSetups) Readiness(ctx context.Context, userID string) folderlook.Readiness {
	b := s.builder
	home, _ := os.UserHomeDir()
	ready := folderlook.Readiness{InstalledApps: folderdigest.DetectInstalledApps(home)}
	// One read of an integration's install facts serves both its readiness
	// and the version its install would put in place.
	type integrationRead struct {
		facts foldersetup.Plugin
		err   error
	}
	reads := map[string]integrationRead{}
	integrationFacts := func(entry reviewedintegration.Entry) (foldersetup.Plugin, error) {
		if read, ok := reads[entry.Key]; ok {
			return read.facts, read.err
		}
		facts, err := b.folderSetupHost.integrationFacts(ctx, userID, entry)
		reads[entry.Key] = integrationRead{facts: facts, err: err}
		return facts, err
	}
	ready.IntegrationReady = func(key string) bool {
		entry, ok := reviewedintegration.Get(key)
		if !ok || b.folderSetupHost == nil {
			return false
		}
		facts, err := integrationFacts(entry)
		return err == nil && facts.State == personalassistant.FolderInstallReady
	}
	ready.Release = func(kind, key string) (folderlook.ReleaseFacts, bool) {
		switch kind {
		case folderlook.KindIntegration:
			entry, ok := reviewedintegration.Get(key)
			if !ok {
				return folderlook.ReleaseFacts{}, false
			}
			out := folderlook.ReleaseFacts{Publisher: entry.PublisherLabel, SourceLabel: entry.SourceLabel, SourceURL: entry.SourceRepository}
			if b.folderSetupHost != nil {
				if facts, err := integrationFacts(entry); err == nil {
					out.Version = facts.Version
				}
			}
			return out, true
		case folderlook.KindHomeProvider:
			for _, provider := range reviewedintegration.HomeProviders() {
				if provider.Key == key {
					return folderlook.ReleaseFacts{Publisher: provider.PublisherLabel, SourceLabel: provider.SourceLabel, SourceURL: provider.SourceRepository}, true
				}
			}
		}
		return folderlook.ReleaseFacts{}, false
	}
	ready.HomeExists = func(providerKey string) bool {
		exists, err := reviewedHomeExists(b, userID, providerKey)
		return err == nil && exists
	}
	ready.Home = func(providerKey string) (folderlook.HomeFacts, bool) {
		return folderAgentHomeFacts(ctx, b, userID, providerKey)
	}
	ready.Assistant = func(providerKey, integrationKey string) (folderlook.HomeAssistant, bool) {
		return folderAgentAssistantFacts(ctx, b, userID, providerKey, integrationKey)
	}
	return ready
}

// Run carries out a Tools-stage plan: each selected integration is installed
// (or enabled, or updated) through the host's install quest, then its
// components are attached to this workspace. Nothing else is touched.
// It reports what the run made (partial when it stopped) for the card's
// receipt: plugins from the install lines' receipt words, the Home and its
// hires from the Home stage, a group's members from the store.
func (s folderAgentSetups) Run(ctx context.Context, rec folderagent.Record, plan folderagent.Plan, update func([]personalassistant.FolderPlanLine)) folderagent.RunResult {
	receipt := &folderagent.SetupReceipt{}
	var last []personalassistant.FolderPlanLine
	status, reason := s.run(ctx, rec, plan, func(lines []personalassistant.FolderPlanLine) {
		last = lines
		update(lines)
	}, receipt)
	receipt.Installed = installedFrom(last)
	return folderagent.RunResult{Status: status, StopReason: reason, Receipt: receipt}
}

// installedFrom are the plugins a run's done install lines name
// ("Installed <name> <version>").
func installedFrom(lines []personalassistant.FolderPlanLine) []string {
	var out []string
	for _, line := range lines {
		if line.State != personalassistant.FolderLineDone {
			continue
		}
		if line.Kind != personalassistant.FolderPlanIntegration && line.Kind != personalassistant.FolderPlanProvider &&
			line.Kind != personalassistant.FolderPlanHome && line.Kind != folderagent.FolderPlanHomeTools {
			continue
		}
		if name, ok := strings.CutPrefix(line.Progress, "Installed "); ok && name != "" {
			out = append(out, name)
		}
	}
	return out
}

// groupMembers are the workspaces now inside the group, by name and route.
func (b *ServerBuilder) groupMembers(groupID string) []folderagent.WorkspaceRef {
	ids, err := b.workspaceStore.List()
	if err != nil {
		return nil
	}
	var out []folderagent.WorkspaceRef
	for _, id := range ids {
		ws, err := b.workspaceStore.Get(id)
		if err != nil || ws == nil || ws.ParentID != groupID || ws.GetStatus() == workspace.StatusTrashed {
			continue
		}
		out = append(out, folderagent.WorkspaceRef{ID: ws.ID, Name: ws.Name, Route: workspaceRoute(ws.FolderSlug)})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func (s folderAgentSetups) run(ctx context.Context, rec folderagent.Record, plan folderagent.Plan,
	update func([]personalassistant.FolderPlanLine), made *folderagent.SetupReceipt) (string, string) {
	b := s.builder
	// Re-read the trusted anchor at the mutation boundary, before group,
	// provider, library, placement, or capability dispatch can write anything.
	if b.folderAgentService == nil || b.folderAgentService.CheckPlanAt(rec.Key(), plan) != nil || !b.mapFeedStillContained(rec) {
		return personalassistant.FolderSetupStopped, personalassistant.FolderStopPlanChanged
	}
	// A linked folder's run never reshapes or moves the workspace it runs in:
	// no group, no Home (link-folder-look). CheckPlanAt refuses one already;
	// this guard stands even if that check changes.
	if rec.Linked() && (plan.Stage == foldermap.StageGroup || plan.Stage == foldermap.StageHome) {
		return personalassistant.FolderSetupStopped, personalassistant.FolderStopPlanChanged
	}
	lines := append([]personalassistant.FolderPlanLine(nil), plan.Lines...)
	// set moves every unfinished line of a kind; setLine one line by name. Each
	// carries the runner's words for the line (empty keeps working words, and
	// clears them on done) and stamps its start and finish times.
	set := func(kind, state, progress string) {
		now := time.Now().UTC()
		for i := range lines {
			if lines[i].Kind == kind && lines[i].State != personalassistant.FolderLineDone {
				lines[i].Mark(state, progress, now)
			}
		}
		update(append([]personalassistant.FolderPlanLine(nil), lines...))
	}
	stop := func(kind, reason string, cause error) (string, string) {
		set(kind, personalassistant.FolderLineFailed, "")
		fields := logger.Fields{"workspace_id": rec.WorkspaceID, "reason": reason}
		if cause != nil {
			fields["error"] = cause.Error()
		}
		logger.Warn("Folder agent setup stopped", fields)
		return personalassistant.FolderSetupStopped, reason
	}
	setLine := func(name, state, progress string) {
		now := time.Now().UTC()
		for i := range lines {
			if lines[i].Name == name {
				lines[i].Mark(state, progress, now)
			}
		}
		update(append([]personalassistant.FolderPlanLine(nil), lines...))
	}
	if plan.Stage == foldermap.StageGroup {
		reason, err := b.runFolderAgentGroup(ctx, rec, lines, setLine)
		for _, l := range lines {
			if l.Kind == folderagent.FolderPlanPromote && l.State == personalassistant.FolderLineDone {
				made.Group = true
				made.Members = b.groupMembers(rec.WorkspaceID)
			}
		}
		if err != nil {
			logger.Warn("Folder agent group setup stopped", logger.Fields{"workspace_id": rec.WorkspaceID, "reason": reason, "error": err.Error()})
			return personalassistant.FolderSetupStopped, reason
		}
	}
	for _, candidate := range plan.Candidates {
		switch candidate.Kind {
		case folderlook.KindSkill, folderlook.KindMCP, folderlook.KindPlugin:
			line := ""
			for _, l := range lines {
				if l.Kind == folderagent.FolderPlanAddOn && strings.Contains(l.Name, candidate.Name) {
					line = l.Name
					break
				}
			}
			setLine(line, personalassistant.FolderLineWorking, "")
			if err := b.addFolderAgentAddOn(ctx, rec.WorkspaceID, candidate); err != nil {
				setLine(line, personalassistant.FolderLineFailed, "")
				logger.Warn("Folder agent setup stopped", logger.Fields{"workspace_id": rec.WorkspaceID, "add_on": candidate.ID, "error": err.Error()})
				return personalassistant.FolderSetupStopped, personalassistant.FolderStopInstallFailed
			}
			setLine(line, personalassistant.FolderLineDone, "")
			continue
		case folderlook.KindHomeProvider:
			receipt, err := b.runFolderAgentHome(ctx, rec, candidate, plan, lines, setLine)
			if receipt.homeID != "" {
				made.Home = &folderagent.WorkspaceRef{ID: receipt.homeID, Name: receipt.homeName,
					Route: folderAgentWorkspaces{builder: b}.Route(receipt.homeID)}
				made.HomeCreated = receipt.created
			}
			made.Hired = append(made.Hired, receipt.hired...)
			made.LibraryRootID, made.PartialListing = receipt.rootID, receipt.partial
			made.Listed, made.ListedNoun, made.Unreached = receipt.listed, receipt.listedNoun, receipt.unreached
			var stopped *homeStageStop
			if errors.As(err, &stopped) {
				logger.Warn("Folder agent Home setup stopped", logger.Fields{"workspace_id": rec.WorkspaceID, "reason": stopped.reason, "error": stopped.cause.Error()})
				return personalassistant.FolderSetupStopped, stopped.reason
			}
			if err != nil {
				return personalassistant.FolderSetupStopped, personalassistant.FolderStopFailed
			}
			for i := range lines {
				if lines[i].Kind == personalassistant.FolderPlanSongs {
					lines[i].Detail = folderagent.HomeReceiptLine(receipt.listed, receipt.unreached, rec.Facts)
				}
			}
			update(append([]personalassistant.FolderPlanLine(nil), lines...))
			continue
		case folderlook.KindFileCurator:
			// A recommendation on a hire plan cannot build. Only the separate reviewed station press installs, associates the lead, grants the folder or scans.
			set(folderagent.FolderPlanFilingAdvice, personalassistant.FolderLineDone, "")
			continue
		case folderlook.KindIntegration:
		default:
			return stop(personalassistant.FolderPlanWorkspace, personalassistant.FolderStopPlanChanged, errors.New("candidate kind not runnable: "+candidate.Kind))
		}
		entry, ok := reviewedintegration.Get(candidate.IntegrationKey)
		if !ok || b.folderSetupHost == nil {
			return stop(personalassistant.FolderPlanIntegration, personalassistant.FolderStopInstallFailed, errors.New("unknown integration"))
		}
		step := folderAgentIntegration{
			words: integrationWords{plugin: entry.PluginName(), tools: entry.DisplayName, workspace: rec.WorkspaceName},
			facts: func(ctx context.Context) (foldersetup.Plugin, error) {
				return b.folderSetupHost.integrationFacts(ctx, rec.OwnerUserID, entry)
			},
			install: func(ctx context.Context) (foldersetup.Journey, error) {
				if b.setupJourneyService == nil {
					return nil, errors.New("no setup journey service")
				}
				install, err := b.setupJourneyService.ForHostQuest(ctx, rec.OwnerUserID, entry.InstallQuestID())
				if err != nil {
					return nil, err
				}
				return scopedJourney{service: install, userID: rec.OwnerUserID}, nil
			},
			connect: func() error {
				if b.pluginHandler == nil {
					return errors.New("no plugin manager")
				}
				result, err := pluginworkspace.New(b.pluginHandler.Manager(), b.workspaceStore).Reconcile(pluginworkspace.Request{
					WorkspaceID: rec.WorkspaceID, Plugins: []string{entry.PluginID},
				})
				if err == nil && result.SaveErr != nil {
					err = result.SaveErr
				}
				return err
			},
		}
		if kind, reason, err := runFolderAgentIntegration(ctx, step, set); err != nil {
			return stop(kind, reason, err)
		}
	}
	if len(plan.RuleIDs) > 0 {
		err := workspace.NewMemoryStore(b.workspaceFileStore).AcceptRuleProposals(rec.WorkspaceID, plan.RuleRevision, workspace.ProposalFromLook, rec.RuleSource, plan.RuleIDs, nil)
		if err != nil {
			return stop(folderagent.StepRules, personalassistant.FolderStopPlanChanged, err)
		}
		set(folderagent.StepRules, personalassistant.FolderLineDone, "")
	}
	// A linked folder's "what it is" line (hire-starts-look PRD 36, 43): one
	// entry for this link, replacing its earlier one. If Memory cannot be
	// written the step says so and the steps that ran stand.
	if plan.RememberText != "" && rec.Linked() {
		memory := folderAgentMemory{store: workspace.NewMemoryStore(b.workspaceFileStore)}
		if err := memory.RememberLinked(rec.WorkspaceID, rec.Link, plan.RememberText, folderagent.LinkedMemoryProvenance(rec)); err != nil {
			logger.Warn("Could not save what a linked folder is in Memory", logger.Fields{"workspace_id": rec.WorkspaceID, "error": err.Error()})
			set(folderagent.StepRemember, personalassistant.FolderLineFailed, "Memory could not be saved: "+err.Error())
		} else {
			set(folderagent.StepRemember, personalassistant.FolderLineDone, "")
		}
	}
	set(personalassistant.FolderPlanFolder, personalassistant.FolderLineDone, "")
	return personalassistant.FolderSetupDone, ""
}

// folderAgentIntegration is what one reviewed integration's step needs from
// the host: its words, its install facts, its install quest and the connect.
type folderAgentIntegration struct {
	words   integrationWords
	facts   func(context.Context) (foldersetup.Plugin, error)
	install func(context.Context) (foldersetup.Journey, error)
	connect func() error
}

// runFolderAgentIntegration installs the integration when the facts say it
// is not ready, then connects its tools to the workspace. Each boundary moves
// its line with live words; done lines carry the receipt words. A failure
// returns the line kind that failed and the stop reason.
func runFolderAgentIntegration(ctx context.Context, step folderAgentIntegration, set func(kind, state, progress string)) (string, string, error) {
	words := step.words
	set(personalassistant.FolderPlanIntegration, personalassistant.FolderLineWorking, words.phase(foldersetup.IntegrationChecking))
	facts, err := step.facts(ctx)
	if err != nil {
		return personalassistant.FolderPlanIntegration, personalassistant.FolderStopInstallFailed, err
	}
	words.version = facts.Version
	installed := ""
	if facts.State != personalassistant.FolderInstallReady {
		install, err := step.install(ctx)
		if err != nil {
			return personalassistant.FolderPlanIntegration, personalassistant.FolderStopInstallFailed, err
		}
		if err := foldersetup.InstallReviewedIntegration(ctx, install, facts.State, facts.PluginID, facts.Version,
			func(phase foldersetup.IntegrationPhase) {
				set(personalassistant.FolderPlanIntegration, personalassistant.FolderLineWorking, words.phase(phase))
			}); err != nil {
			reason := foldersetup.StopReason(err)
			if reason == "" {
				reason = personalassistant.FolderStopInstallFailed
			}
			return personalassistant.FolderPlanIntegration, reason, err
		}
		installed = words.installed()
	}
	set(personalassistant.FolderPlanIntegration, personalassistant.FolderLineDone, installed)
	set(personalassistant.FolderPlanWorkspace, personalassistant.FolderLineWorking, words.enabling())
	if err := step.connect(); err != nil {
		return personalassistant.FolderPlanWorkspace, personalassistant.FolderStopFailed, err
	}
	set(personalassistant.FolderPlanWorkspace, personalassistant.FolderLineDone, words.connected())
	return "", "", nil
}

// integrationWords are the live and receipt words of one reviewed
// integration's lines (PRD FR6, FR10). Names come from the reviewed entry and
// the version from the host's facts, never from the plugin's own text.
type integrationWords struct {
	plugin, tools, workspace, version string
}

func (w integrationWords) release() string {
	if w.version == "" {
		return w.plugin
	}
	return w.plugin + " " + w.version
}

func (w integrationWords) phase(phase foldersetup.IntegrationPhase) string {
	switch phase {
	case foldersetup.IntegrationChecking:
		return "Checking the reviewed release"
	case foldersetup.IntegrationDownloading:
		return "Downloading " + w.release()
	case foldersetup.IntegrationVerifying:
		return "Verifying " + w.release()
	case foldersetup.IntegrationEnabling:
		return "Enabling " + w.release()
	}
	return ""
}

func (w integrationWords) enabling() string { return "Enabling it in " + w.workspace }

func (w integrationWords) installed() string { return "Installed " + w.release() }

func (w integrationWords) connected() string {
	return "Connected " + w.tools + " tools to " + w.workspace
}
