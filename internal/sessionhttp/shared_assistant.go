package sessionhttp

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projectstaffing"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// These are the two reviewed provider contracts, not a general rule that
// roles with similar names or a common plugin may substitute for one another.
type assistantPair struct {
	song, studio         workspace.AssistantProjectProviderOwner
	songRole, studioRole workspace.AssistantProgramRoleSpec
}

func (p assistantPair) team() projectstaffing.Team {
	return projectstaffing.Team{PluginID: p.song.PluginID, BlueprintID: p.song.BlueprintID, Digest: p.song.ProjectTeamDigest, Roles: []workspace.AssistantProgramRoleSpec{p.songRole}}
}

func uniqueAssistantApp(installed []plugin.InstalledPlugin, homeID, pluginID string) *plugin.InstalledPlugin {
	var app *plugin.InstalledPlugin
	homes := 0
	for i := range installed {
		if strings.EqualFold(installed[i].Name, homeID) {
			homes++
		}
		if !strings.EqualFold(installed[i].Name, pluginID) {
			continue
		}
		if app != nil {
			return nil
		}
		app = &installed[i]
	}
	if homes != 1 || app == nil || !app.Enabled || app.Name != pluginID {
		return nil
	}
	return app
}

func installedAssistantPair(installed []plugin.InstalledPlugin, owner *workspace.AssistantProgramHomeOwner) (assistantPair, bool) {
	var pair assistantPair
	if owner == nil {
		return pair, false
	}
	spec, ok := folderdigest.SharedAssistantForHome(owner.PluginID, owner.ProgramID)
	if !ok {
		return pair, false
	}
	app := uniqueAssistantApp(installed, spec.HomePluginID, spec.PluginID)
	if app == nil {
		return pair, false
	}
	for _, bp := range app.ResolvedBlueprints {
		project := bp.Template.AssistantProject
		var pin *workspace.AssistantProjectProviderOwner
		var role *workspace.AssistantProgramRoleSpec
		var seat folderdigest.AssistantSeat
		switch bp.ID {
		case spec.Project.BlueprintID:
			pin, role, seat = &pair.song, &pair.songRole, spec.Project
		case spec.Catalog.BlueprintID:
			pin, role, seat = &pair.studio, &pair.studioRole, spec.Catalog
		default:
			continue
		}
		if pin.PluginID != "" || project == nil || bp.Version != seat.Version || project.IsResource() != (seat == spec.Catalog) ||
			project.ID != seat.TeamID || project.Version != 1 || len(project.Roles) != 1 {
			return pair, false
		}
		*pin = workspace.AssistantProjectProviderOwner{PluginID: app.Name, PluginVersion: app.Version, BlueprintID: bp.ID, BlueprintVersion: bp.Version,
			ProjectTeamID: project.ID, ProjectTeamSchema: project.SchemaVersion, ProjectTeamVersion: project.Version,
			ProjectTeamDigest: projecttemplates.AssistantProjectDigest(project), WorkspaceKind: project.WorkspaceKind,
			PluginGeneration: app.EvidenceGeneration(), ComponentFingerprint: app.ComponentFingerprint}
		roles, ok := plugin.ExactIndependentProjectRoles(installed, owner, pin)
		if !ok || len(roles) != 1 || roles[0].ID != seat.RoleID || !roles[0].Required || !roles[0].Primary || roles[0].SystemPrompt == "" {
			return pair, false
		}
		*role = roles[0]
	}
	return pair, pair.song.Valid() && pair.studio.Valid()
}

// AdviceModel resolves a model without invoking it. Only the profile's model
// selection crosses contexts, never its settings, tools, prompt or messages.
type AdviceModel func(name, provider, model string, hire bool) (string, string, ReplyNoteChat)

func (h *Handler) SetAdviceModel(resolve AdviceModel, create func(provider, model string) projectstaffing.SharedCreate) {
	h.adviceModel, h.adviceCreator = resolve, create
}

type assistantReview struct {
	Name         string                 `json:"name,omitempty"`
	Provider     string                 `json:"provider,omitempty"`
	Model        string                 `json:"model,omitempty"`
	Hired        bool                   `json:"hired"`
	Resume       bool                   `json:"resume,omitempty"`
	Sharing      bool                   `json:"sharing"`
	Review       string                 `json:"review,omitempty"`
	Notice       string                 `json:"notice,omitempty"`
	Destinations []resourceWorkspaceRef `json:"destinations,omitempty"`
	pair         assistantPair
	source       store.StaffingSelection
	identity     string
	chat         ReplyNoteChat
}

func (h *Handler) reviewAssistant(ctx context.Context, scope projectlibrary.Scope) assistantReview {
	var plan assistantReview
	spec, ok := folderdigest.SharedAssistantForHome(scope.ProviderID, scope.ProgramID)
	if !ok {
		return plan
	}
	plan.Notice = "Setup advice is read-only here. Check that the Base and its compatible " + spec.Name + " plugin are enabled."
	home, err := h.workspaceTaskStore.Get(scope.HomeID)
	state := homeState(home, err)
	if state == nil || home.ID != scope.HomeID || home.OwnerUserID != scope.OwnerUserID || home.GetAssistantProjectLink() != nil || state.Key.Normalize().OwnerUserID != scope.OwnerUserID ||
		!h.assistantLibraryProviderEvidence(scope, home) || h.projectStaffing == nil || h.agentStore == nil {
		return plan
	}
	installed, err := h.installedPluginLister.List()
	if err != nil {
		return plan
	}
	pair, ok := installedAssistantPair(installed, state.HomeProvider)
	if !ok {
		return plan
	}
	plan.pair = pair
	team := pair.team()
	consent := state.StaffingConsentFor(team.PluginID, team.BlueprintID)
	plan.Notice = "The shared assignment could not be verified. Review the team before continuing."
	if consent != nil {
		if consent.Validate() != nil || consent.TeamDigest != team.Digest || len(consent.Roles) != 1 || consent.Roles[0].RoleID != pair.songRole.ID {
			return plan
		}
		plan.Sharing = consent.Active()
		entry := consent.Roles[0]
		if entry.AgentName != "" || (entry.PendingName != "" && h.projectStaffing.AgentExists(entry.PendingName)) {
			snapshot := store.ReadStaffingSnapshot(ctx, h.agentStore)
			name, err := h.projectStaffing.VerifiedHire(home.ID, team)
			if err != nil {
				if !h.projectStaffing.PendingSkillHire(home.ID, team, entry) || h.projectStaffing.ResumeSkills == nil {
					return plan
				}
				plan.Resume, name = true, entry.PendingName
			}
			for _, p := range snapshot.Profiles {
				if p.Name == name && !p.Paused && p.Witness != "" {
					plan.Hired, plan.Name, plan.Provider, plan.Model = !plan.Resume, name, p.Provider, p.Model
					plan.source = store.StaffingSelection{Name: name, Witness: p.Witness}
				}
			}
			if plan.source.Witness == "" {
				return plan
			}
			if plan.Hired {
				plan.identity = h.catalogIdentity(home.ID, pair.songRole.ID, name)
				if plan.identity == "" {
					return plan
				}
			}
		} else if entry.PendingName != "" {
			plan.Name = entry.PendingName
		}
	}
	if plan.Name == "" {
		plan.Name = h.projectStaffing.FreeName(home.ID, pair.songRole.Label)
	}
	if plan.Name == "" || (!plan.Hired && h.sharedAgentCreator == nil) {
		return plan
	}
	plan.Notice = "Choose an available model that supports isolated advice, then try again."
	if h.adviceModel == nil {
		return plan
	}
	plan.Provider, plan.Model, plan.chat = h.adviceModel(plan.Name, plan.Provider, plan.Model, !plan.Hired && !plan.Resume)
	if plan.chat == nil || plan.Provider == "" || plan.Model == "" {
		return plan
	}
	plan.Notice = ""
	plan.Review, _ = digestJSON([]any{scope, state.HomeProvider, pair.song, pair.studio, consent, plan.Name, plan.Provider, plan.Model, plan.source.Witness, plan.identity})
	return plan
}

// catalogIdentity is computed only after VerifiedHire checks the creation
// evidence. Model and display edits do not change who owns this attachment.
func (h *Handler) catalogIdentity(homeID, roleID, name string) string {
	if h.agentStore == nil {
		return ""
	}
	root, ok := h.agentStore.GetAgent(name)
	if !ok || root == nil {
		return ""
	}
	var proof any
	switch {
	case root.AssistantSetup != nil && root.AssistantSetup.ID != "":
		proof = root.AssistantSetup.ID
	case root.Statistics != nil && !root.Statistics.CreatedAt.IsZero():
		proof = root.Statistics.CreatedAt.UTC()
	default:
		return ""
	}
	identity, _ := digestJSON([]any{homeID, roleID, proof})
	return identity
}

func (h *Handler) hireReviewedAdvisor(ctx context.Context, tx *projectstaffing.Tx, plan assistantReview) error {
	create := h.sharedAgentCreator
	if h.adviceCreator != nil {
		create = h.adviceCreator(plan.Provider, plan.Model)
	}
	return tx.HireForAdvice(ctx, plan.pair.team(), plan.Name, plan.chat != nil, create)
}

type assistantAction struct {
	Action   string `json:"action"`
	Review   string `json:"review"`
	Question string `json:"question,omitempty"`
}

func (a assistantAction) valid(confirm string) bool {
	if len(a.Review) != 64 || len(a.Question) > 4000 {
		return false
	}
	return (a.Action == confirm && a.Question == "") || (a.Action == "ask" && a.Question != "")
}

var errAdviceChanged = errors.New("assistant review changed")

// Destinations are navigation, never execution evidence. A song must be a
// tracked copy with its actual bound instance, not merely a namesake.
func (h *Handler) assistantDestinations(ctx context.Context, scope projectlibrary.Scope, plan assistantReview) []resourceWorkspaceRef {
	if !plan.Hired || plan.Review == "" {
		return nil
	}
	children, err := workspace.NewAssistantProgramStore(h.workspaceTaskStore).LinkedProjects(scope.HomeID)
	if err != nil {
		return nil
	}
	consent, err := h.projectStaffing.Consents().ReadFor(scope.HomeID, plan.pair.song.PluginID, plan.pair.song.BlueprintID)
	if err != nil || consent == nil || len(consent.Roles) != 1 {
		return nil
	}
	tracked := map[string]bool{}
	for _, copy := range consent.Roles[0].Copies {
		tracked[copy.WorkspaceID] = true
	}
	var destinations []resourceWorkspaceRef
	for _, ws := range children {
		link := ws.GetAssistantProjectLink()
		if link == nil || link.ProjectProvider == nil || ws.OwnerUserID != scope.OwnerUserID || !workspace.IsCanonicalWorkspaceSlug(ws.FolderSlug) {
			continue
		}
		ref := resourceWorkspaceRef{ID: ws.ID, Name: ws.Name, URL: "/workspaces/" + url.PathEscape(ws.FolderSlug)}
		if workspace.SameResourceAttachment(link.ProjectProvider, &plan.pair.studio) {
			seat, err := h.reviewCatalog(ctx, scope, ws.ID)
			if err != nil || !seat.Assigned || seat.identity != plan.identity {
				continue
			}
			ref.Name = "Catalog · " + ws.Name
			ref.URL += "/catalog"
			destinations = append(destinations, ref)
		} else if tracked[ws.ID] && link.ProjectProvider.ProjectTeamDigest == plan.pair.song.ProjectTeamDigest && link.ProjectProvider.PluginID == plan.pair.song.PluginID && link.ProjectProvider.BlueprintID == plan.pair.song.BlueprintID {
			instance := (projectstaffing.Song{Project: ws, Link: link}).FilledRoles()[plan.pair.songRole.ID]
			if instance.Name == plan.Name && instance.RoleID == plan.pair.songRole.ID {
				ref.Name = "Song · " + ws.Name
				destinations = append(destinations, ref)
			}
		}
	}
	return destinations
}

// Inventory belongs on the authorized Catalog surface, never in free-form
// setup advice. Route known resource requests without consulting the model.
var catalogTopic = regexp.MustCompile(`(?i)\b(catalog(?:ue)?s?|inventor(?:y|ies)|templates?|scripts?|presets?|effects?|instruments?|plug[ -]?ins?|vsts?|fx chains?|approved sources?|installed resources?)\b`)

const catalogHandoff = "I can’t see your inventory from this Base. Open Studio’s Catalog to check approved sources and ask about listed resources."

// SharedAssistant is owner-only. The Base never becomes a project and never
// acquires a Manager binding or a chat session by asking a question.
func (h *Handler) SharedAssistant(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	if r.URL.RawQuery != "" {
		_ = orihttp.RespondBadRequest(w, "Invalid assistant request")
		return
	}
	ctx := r.Context()
	w.Header().Set("Cache-Control", "no-store")
	show := func() {
		plan := h.reviewAssistant(ctx, scope)
		plan.Destinations = h.assistantDestinations(ctx, scope, plan)
		_ = orihttp.RespondSuccess(w, plan)
	}
	if r.Method == http.MethodGet {
		show()
		return
	}
	var req assistantAction
	if !decodeStrictAction(w, r, &req, "Invalid assistant request") {
		return
	}
	req.Question = strings.TrimSpace(req.Question)
	if h.projectStaffing == nil || !req.valid("hire") {
		_ = orihttp.RespondBadRequest(w, "Review the assistant and choose one action.")
		return
	}
	var plan assistantReview
	err := h.projectStaffing.WithHome(scope.HomeID, func(tx *projectstaffing.Tx) error {
		plan = h.reviewAssistant(ctx, scope)
		if plan.Review != req.Review {
			return errAdviceChanged
		}
		if req.Action == "hire" && !plan.Hired {
			return h.hireReviewedAdvisor(ctx, tx, plan)
		}
		if !plan.Hired {
			return errAdviceChanged
		}
		return nil
	})
	if err != nil {
		_ = orihttp.RespondConflict(w, "The assistant or team changed. Review the current assignment again.")
		return
	}
	if req.Action == "hire" {
		show()
		return
	}
	if catalogTopic.MatchString(req.Question) {
		_ = orihttp.RespondSuccess(w, map[string]string{"answer": catalogHandoff, "name": plan.Name})
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	response, err := plan.chat(ctx, llm.ChatRequest{Isolated: true, Model: plan.Model, MaxTokens: 1000,
		SystemPrompt: plan.pair.studioRole.SystemPrompt + "\nCurrent context: Base setup advice only. You have no access to settings, catalogs, workspaces or tools. For inventory questions reply only CATALOG. Do not claim to have inspected or changed anything. Reply briefly in plain text without Markdown.",
		Messages:     []llm.Message{llm.NewUserMessage(req.Question)}})
	if err != nil || response == nil || len(response.ToolCalls) != 0 || strings.TrimSpace(response.Content) == "" {
		_ = orihttp.RespondConflict(w, "No advice was returned. Check the assistant’s model and provider.")
		return
	}
	if h.reviewAssistant(ctx, scope).Review != plan.Review {
		_ = orihttp.RespondConflict(w, "The assignment changed. Ask again.")
		return
	}
	answer := response.Content
	if strings.EqualFold(strings.TrimSpace(answer), "catalog") {
		answer = catalogHandoff
	}
	_ = orihttp.RespondSuccess(w, map[string]string{"answer": answer, "name": plan.Name})
}
