package server

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/assistantsetup"
	"github.com/johnjallday/ori-agent/internal/filejanitor"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/folderpath"
	"github.com/johnjallday/ori-agent/internal/foldersetup"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// inboxRow returns the host's built-in inbox-folder setup for an offer about an
// inbox folder's root. A suppressed capability, a supporting link and a
// collection have none.
func inboxRow(offer personalassistant.FolderOffer) (folderdigest.CapabilityRow, bool) {
	if !personalassistant.IsInboxOffer(offer) {
		return folderdigest.CapabilityRow{}, false
	}
	return folderdigest.InboxCapability()
}

type folderManagerPlanner interface {
	ReviewFolderManager(name string) (sessionhttp.ReviewedTemplateCreationPlan, error)
	ReviewInboxRoot(path string) (*workspace.Workspace, error)
	WorkspaceNameTaken(ctx context.Context, name string) bool
	SavedAgentModel(name string) (provider, model string, found bool)
}

// Only previously accepted setups use the grant and scan collaborators.
type inboxTeam interface {
	CreateReviewedFileJanitor(ctx context.Context, request sessionhttp.ReviewedTemplateCreationRequest) (sessionhttp.ReviewedTemplateCreationResult, error)
	SavedAgentModel(name string) (provider, model string, found bool)
}

// inboxJanitor is the slice of File Janitor an inbox setup needs: the root and
// ownership checks, the grant, the manual-scan decision and the first batch.
type inboxJanitor interface {
	FolderOwner(root string) (*filejanitor.RootOwner, bool)
	ReviewSelectedSetup(workspaceID, path string, recipes []workspace.AutomationRecipe) (filejanitor.SelectedSetupReview, error)
	ConfirmSetup(req filejanitor.SetupRequest) (filejanitor.Status, error)
	Status(workspaceID string) (filejanitor.Status, error)
	RecordManualSetupDecision(workspaceID, rootID string, reviewedAt time.Time) (filejanitor.Status, error)
	ScanOperationReceipt(workspaceID, operationID string) (filejanitor.ScanOperationReceipt, bool, error)
	ListBatches(workspaceID string) ([]filejanitor.JanitorBatch, error)
}

// inboxReviewer reads the monitoring terms and prepares the first review: the
// assisted-setup adapter's own preparation step, with the monitoring choice
// made by the card.
type inboxReviewer interface {
	ReviewMonitoring(ctx context.Context, ownerUserID, workspaceID string) (assistantsetup.MonitoringFacts, error)
	prepareFirstReview(ctx context.Context, request assistantsetup.PrepareReviewRequest, monitoring bool) (assistantsetup.PrepareReviewResult, error)
}

// inboxCollaborators are resolved at call time: the session handler, File
// Janitor and the workspace store are wired in later phases than the folder
// digest. Tests supply fakes through folderSetupHost.inbox.
type inboxCollaborators struct {
	team      inboxTeam
	janitor   inboxJanitor
	review    inboxReviewer
	workspace func(id string) (*workspace.Workspace, error)
}

func (h *folderSetupHost) inboxDeps() (inboxCollaborators, bool) {
	if h == nil {
		return inboxCollaborators{}, false
	}
	if h.inbox != nil {
		return *h.inbox, true
	}
	b := h.builder
	if b == nil || b.sessionHandler == nil || b.fileJanitorService == nil || b.workspaceFileStore == nil {
		return inboxCollaborators{}, false
	}
	return inboxCollaborators{
		team: b.sessionHandler, janitor: b.fileJanitorService, review: b.assistantSetupAdapter(),
		workspace: b.workspaceFileStore.Get,
	}, true
}

// inboxRefused is a plan that cannot be offered because of the folder itself:
// another workspace already tidies it, or File Janitor refuses the root. The
// card shows the message, and for an owner the page that opens it.
type inboxRefused struct {
	reason, message, ownerName, ownerRoute string
}

func (e inboxRefused) Error() string              { return e.message }
func (e inboxRefused) Unwrap() error              { return errSetupUnavailable }
func (e inboxRefused) SetupPreviewReason() string { return e.reason }
func (e inboxRefused) SetupRefusal() (message, ownerName, ownerRoute string) {
	return e.message, e.ownerName, e.ownerRoute
}

func inboxRootRefusal(planner folderManagerPlanner, path, user string) error {
	ws, err := planner.ReviewInboxRoot(path)
	if ws != nil {
		refused := inboxRefused{reason: "folder_tidied", message: "Filing already manages this folder."}
		if ws.OwnerUserID == user && todaySafeFolderSlug(ws.FolderSlug) {
			refused.ownerName = strings.TrimSpace(ws.Name)
			refused.ownerRoute = "/workspaces/" + ws.FolderSlug + "?panel=file-janitor"
		}
		return refused
	}
	if err != nil {
		message := "This folder is unavailable or already belongs to another workspace."
		var refusal *folderpath.RootError
		if errors.As(err, &refusal) {
			message = refusal.Message
		}
		return inboxRefused{reason: "root_refused", message: message}
	}
	return nil
}

var inboxSafeSlug = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,79}$`)

func todaySafeFolderSlug(slug string) bool { return inboxSafeSlug.MatchString(slug) }

// inboxNameTries bounds the search for a free workspace name ("Downloads 2").
const inboxNameTries = 20

// freeInboxWorkspaceName is the folder's own name, or the next free one when a
// workspace already has it: the same " 2", " 3" rule a hire from the Agents
// page applies. Empty when none of the tries is free.
func freeInboxWorkspaceName(ctx context.Context, team folderManagerPlanner, name string) string {
	name = strings.TrimSpace(name)
	for n := 1; n <= inboxNameTries && name != ""; n++ {
		candidate := name
		if n > 1 {
			suffix := fmt.Sprintf(" %d", n)
			base := []rune(name)
			if limit := personalassistant.HireWorkspaceNameMaxRunes - len(suffix); len(base) > limit {
				base = base[:limit]
			}
			candidate = strings.TrimSpace(string(base)) + suffix
		}
		if !team.WorkspaceNameTaken(ctx, candidate) {
			return candidate
		}
	}
	return ""
}

// inboxPlan builds the review of an inbox folder's setup from canonical state:
// the selection's witness and the ordinary manager plan. It reads no file in the
// folder, calls no model and creates nothing. A state it cannot describe
// honestly yields no plan.
func (h *folderSetupHost) inboxPlan(ctx context.Context, req personalassistant.FolderSetupRequest, row folderdigest.CapabilityRow) (personalassistant.FolderSetupPlan, error) {
	planner := h.managerPlanner
	if planner == nil && h.builder != nil && h.builder.sessionHandler != nil {
		planner = h.builder.sessionHandler
	}
	review := req.Offer.ConversationReview
	if planner == nil || review == nil || strings.TrimSpace(review.CandidateIdentity) == "" || strings.TrimSpace(req.Offer.Subject.Name) == "" {
		return personalassistant.FolderSetupPlan{}, errSetupUnavailable
	}
	if path := strings.TrimSpace(req.Path); path != "" {
		if refusal := inboxRootRefusal(planner, path, req.UserID); refusal != nil {
			return personalassistant.FolderSetupPlan{}, refusal
		}
	}
	name := freeInboxWorkspaceName(ctx, planner, setupWorkspaceName(req))
	if name == "" {
		return personalassistant.FolderSetupPlan{}, folderSetupPreviewError("name_taken")
	}
	team, err := planner.ReviewFolderManager(name)
	if err != nil || len(team.Roles) != 1 || team.BlueprintID != "blank" {
		return personalassistant.FolderSetupPlan{}, folderSetupPreviewError("assistant_unavailable")
	}
	role := team.Roles[0]
	intent := personalassistant.FolderInboxIntent{
		HireOnly:      true,
		WorkspaceName: name, SubjectKey: req.Offer.Subject.Key, SubjectIdentity: review.CandidateIdentity,
		BlueprintID: team.BlueprintID, BlueprintVersion: row.Builtin.Version, BlueprintDigest: team.BlueprintDigest,
		PlanRevision: team.PlanRevision,
		Agent: personalassistant.FolderInboxAgent{
			RoleID: role.RoleID, Name: role.Name, Action: role.Action, Provider: role.Provider, Model: role.Model,
			ModelConfigured: role.ModelConfigured, ConfigDigest: role.ConfigDigest, Warning: role.Warning,
		},
		Conversation: review.Target.ConversationID + ":" + review.ObservationID + ":" + review.CandidateID,
	}
	if intent.Validate() != nil {
		return personalassistant.FolderSetupPlan{}, errSetupUnavailable
	}
	plan := foldersetup.BuildInboxPlan(foldersetup.InboxFacts{
		Recipe: row.Builtin.Recipe, RecipeVersion: row.Builtin.Version, BlueprintLabel: row.Blueprint.Label, Intent: intent,
	})
	plan.Hire = &personalassistant.FolderHire{
		Mode: personalassistant.FolderHireCreate, AgentName: role.Name,
		RoleLabel: "workspace manager", Model: strings.TrimSpace(role.Model),
	}
	// A model is optional for both new and saved managers.
	if role.Action == personalassistant.FolderSoftwareReuse {
		plan.Hire.Mode = personalassistant.FolderHireBind
		if _, model, found := planner.SavedAgentModel(role.Name); found {
			plan.Hire.Model = strings.TrimSpace(model)
		}
	}
	plan.BriefDefault = personalassistant.FolderDefaultBrief(folderdigest.ShapeInbox, "")
	return plan, nil
}
