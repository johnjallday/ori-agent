package sessionhttp

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Use the same connected, tool-capable models as the folder hire editor.
func (h *Handler) SetJourneyModels(models func(context.Context) []folderagent.HireModel) {
	h.journeyModels = models
}

type welcomeAgent struct {
	Name      string `json:"name"`
	Model     string `json:"model"`
	Provider  string `json:"provider"`
	Character string `json:"character,omitempty"`
	Revision  string `json:"revision"`
}

// Inspect detached definitions at the witness fence, not mutable GetAgent
// pointers. Never copy a private key into a portable workspace to reuse it.
func (h *Handler) welcomeAgents(ctx context.Context, profiles []store.StaffingProfile) ([]welcomeAgent, bool) {
	var saved []welcomeAgent
	complete := true
	for batch := range slices.Chunk(profiles, 100) {
		var selected []store.StaffingSelection
		for _, p := range batch {
			selected = append(selected, store.StaffingSelection{Name: p.Name, Witness: p.Witness})
		}
		err := store.WithStaffingProfiles(ctx, h.agentStore, selected, func(defs map[string]*agent.Agent) error {
			for _, p := range batch {
				a := defs[p.Name]
				if p.Paused || a == nil || a.Settings.APIKey != "" || a.WorkspaceManager != nil || a.AssistantSetup != nil || (a.Metadata != nil && personalassistant.ProfileProvenanceFromTags(p.Name, a.Metadata.Tags).AssistantID != "") {
					continue
				}
				out := welcomeAgent{Name: p.Name, Provider: p.Provider, Model: p.Model, Revision: fmt.Sprintf("%x", sha256.Sum256([]byte(p.Witness)))}
				if a.Appearance != nil && a.Appearance.Mode == "character" && a.Appearance.Character != nil {
					out.Character = a.Appearance.Character.CatalogID
				}
				saved = append(saved, out)
			}
			return nil
		})
		if err != nil {
			complete = false
		}
	}
	// A local provider being registered is not proof its model is available.
	// Probe only after releasing the agent lock.
	saved = slices.DeleteFunc(saved, func(a welcomeAgent) bool {
		return h.workspaceBuild == nil || h.workspaceBuild.ModelAvailable == nil || !h.workspaceBuild.ModelAvailable(a.Provider, a.Model)
	})
	return saved, complete
}

func (h *Handler) welcomeSelection(snapshot store.StaffingSnapshot, name, revision string) bool {
	for _, p := range snapshot.Profiles {
		if p.Name == name {
			choices, _ := h.welcomeAgents(context.Background(), []store.StaffingProfile{p})
			return len(choices) == 1 && choices[0].Revision == revision
		}
	}
	return false
}

func (h *Handler) WorkspaceTeamOptions(w http.ResponseWriter, r *http.Request) {
	if h.agentStore == nil || h.journeyModels == nil {
		_ = orihttp.RespondInternalError(w, "Team options unavailable")
		return
	}
	snapshot := store.ReadStaffingSnapshot(r.Context(), h.agentStore)
	saved, complete := h.welcomeAgents(r.Context(), snapshot.Profiles)
	w.Header().Set("Cache-Control", "no-store")
	_ = orihttp.RespondSuccess(w, map[string]any{"models": h.journeyModels(r.Context()), "saved": saved, "complete": snapshot.Complete && complete, "taken": h.agentStore.ListAgents(), "discovery_roles": workspace.DiscoveryRoles})
}

const (
	managerReceipt    = "welcome_manager_receipt"
	specialistReceipt = "welcome_specialist_receipt"
)

type welcomeReview struct {
	RequestID string            `json:"request_id"`
	Operation string            `json:"operation"`
	Digest    string            `json:"digest"`
	Revision  string            `json:"revision,omitempty"`
	Choice    roleStaffingInput `json:"choice"`
}

func (v welcomeReview) matches(ws *workspace.Workspace) bool {
	id, _ := ws.GetSharedData(creationOperationIDKey)
	digest, _ := ws.GetSharedData(creationOperationDigestKey)
	manual, _ := ws.GetSharedData(manualWorkspaceKey)
	return manual == true && id == v.Operation && digest == v.Digest && ws.Status != workspace.StatusMissing && ws.Status != workspace.StatusTrashed
}

// A slug or a reserved ID is never proof of the target of a deferred hire.
func (h *Handler) welcomeWorkspace(r *http.Request, review welcomeReview) (*workspace.Workspace, bool) {
	id := r.PathValue("workspaceID")
	owner, err := h.creationOperationOwner(r.Context())
	if err != nil || !validCreationOperationID(review.RequestID) || !validCreationOperationID(review.Operation) || h.agentStore == nil || h.journeyModels == nil {
		return nil, false
	}
	op, err := h.readWorkspaceCreationOperation(r.Context(), owner, review.Operation)
	if err != nil || op.WorkspaceID != id || op.State != "complete" || op.Digest != review.Digest {
		return nil, false
	}
	ws, err := h.workspaceTaskStore.Get(id)
	if err != nil || ws == nil || LinkedLookOwner(ws) != owner || !review.matches(ws) {
		return nil, false
	}
	uses, _ := h.managerSlot(ws)
	return ws, uses
}

func (h *Handler) welcomeModel(ctx context.Context, choice roleStaffingInput) bool {
	for _, model := range h.journeyModels(ctx) {
		if model.Provider == choice.Provider && model.Model == choice.Model && model.Model != "" && model.Provider != "" {
			return true
		}
	}
	return false
}

// A strict creation and its workspace bind are separate writes. Retain an
// interrupted definition instead of recursively removing a folder the owner
// may already have edited. Only the same unchanged hire can resume the bind.
func (h *Handler) prepareWelcomeProfile(ctx context.Context, ws *workspace.Workspace, name, ticket string, config *store.CreateAgentConfig) ([]store.StaffingSelection, error) {
	operation, _ := ws.GetSharedData(creationOperationIDKey)
	data, err := json.Marshal([]any{operation, ws.ID, ticket, name, config})
	if err != nil {
		return nil, err
	}
	config.WelcomeHire = fmt.Sprintf("%x", sha256.Sum256(data))
	for _, p := range store.ReadStaffingSnapshot(ctx, h.agentStore).Profiles {
		if p.Name != name {
			continue
		}
		selected := []store.StaffingSelection{{Name: p.Name, Witness: p.Witness}}
		err := store.WithStaffingProfiles(ctx, h.agentStore, selected, func(defs map[string]*agent.Agent) error {
			if !store.MatchesWelcomeHire(defs[name], config.WelcomeHire) {
				return store.ErrStaffingNameTaken
			}
			return nil
		})
		return selected, err
	}
	creator, ok := h.agentStore.(store.StaffingProfileCreator)
	if !ok {
		return nil, store.ErrStaffingSourceChanged
	}
	selection, err := creator.CreateStaffingProfile(ctx, name, config)
	return []store.StaffingSelection{selection}, err
}

// This route can fill only the vacant manager. No look, default-model save,
// proposal, automatic run or second workspace is part of the request.
func (h *Handler) WelcomeManager(w http.ResponseWriter, r *http.Request) {
	var review welcomeReview
	if !orihttp.ParseJSONBody(w, r, &review) {
		return
	}
	ws, ok := h.welcomeWorkspace(r, review)
	if !ok || !manualWorkspace(ws) || !blankLeadVacant(ws) {
		_ = orihttp.RespondConflict(w, "Check the current workspace and its team before hiring.")
		return
	}
	item := review.Choice
	item.RoleID = blankManagerRoleID
	rows, err := normalizeRoleStaffing([]roleStaffingInput{item})
	if err != nil || item.Recommendation != "" || strings.TrimSpace(item.SystemPrompt) != "" {
		_ = orihttp.RespondBadRequest(w, "Check the manager details.")
		return
	}
	choice := rows[blankManagerRoleID]
	if choice.Mode == roleStaffingModeCreate && (validateTemplateAgentOverrideName(choice.Name) != nil || !h.welcomeModel(r.Context(), choice)) {
		_ = orihttp.RespondConflict(w, "Check the manager name and available model again.")
		return
	}
	if err := h.fillReviewedRole(ws, choice, &review); err != nil {
		_ = orihttp.RespondConflict(w, err.Error())
		return
	}
	h.respondWorkspaceRoster(w, ws.ID)
}
