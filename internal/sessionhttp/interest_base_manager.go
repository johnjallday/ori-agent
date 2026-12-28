package sessionhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// BaseManagerChoice is the public choice for one host-declared primary role.
// The client cannot supply the role, instructions, tools or a source witness.
type BaseManagerChoice struct {
	Mode       string                 `json:"mode"`
	Name       string                 `json:"name"`
	Provider   string                 `json:"provider,omitempty"`
	Model      string                 `json:"model,omitempty"`
	Appearance *types.AgentAppearance `json:"appearance,omitempty"`
	Revision   string                 `json:"revision,omitempty"`
}

func (m *BaseManagerChoice) UnmarshalJSON(data []byte) error {
	type choice BaseManagerChoice
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	return decoder.Decode((*choice)(m))
}

var errBaseManager = errors.New("a current Base manager selection is required")

func refuseBaseManager(w http.ResponseWriter) {
	creationOperationError(w, http.StatusConflict, "base_manager_required", "Choose a manager for this Base. Check the name, connected model or saved agent and review again.")
}

func (h *Handler) resolveBaseManager(ctx context.Context, manager *BaseManagerChoice, role string) (roleStaffingInput, store.StaffingSelection, error) {
	var unavailable roleStaffingInput
	var empty store.StaffingSelection
	if manager == nil || h.agentStore == nil || h.journeyModels == nil || manager.Mode == "" ||
		manager.Name != strings.TrimSpace(manager.Name) || strings.ContainsAny(manager.Name, "/\\") ||
		manager.Name == "." || manager.Name == ".." || strings.ContainsFunc(manager.Name, unicode.IsControl) {
		return unavailable, empty, errBaseManager
	}
	items, err := normalizeRoleStaffing([]roleStaffingInput{{
		RoleID: role, Mode: manager.Mode, Name: manager.Name, Provider: manager.Provider, Model: manager.Model, Appearance: manager.Appearance,
	}})
	choice := items[role]
	if err != nil || manager.Mode != choice.Mode || manager.Provider != choice.Provider || manager.Model != choice.Model {
		return unavailable, empty, errBaseManager
	}
	if choice.Mode == roleStaffingModeCreate {
		if manager.Revision != "" || utf8.RuneCountInString(choice.Name) > 60 || !h.welcomeModel(ctx, choice) {
			return unavailable, empty, errBaseManager
		}
		for _, name := range h.agentStore.ListAgents() {
			if strings.EqualFold(choice.Name, name) {
				return unavailable, empty, errBaseManager
			}
		}
		return choice, empty, nil
	}
	snapshot := store.ReadStaffingSnapshot(ctx, h.agentStore)
	if h.welcomeSelection(snapshot, choice.Name, manager.Revision) {
		for _, profile := range snapshot.Profiles {
			if profile.Name == choice.Name {
				return choice, store.StaffingSelection{Name: profile.Name, Witness: profile.Witness}, nil
			}
		}
	}
	return unavailable, empty, errBaseManager
}

// Hold the exact rechecked definition through acceptance. Saved profiles
// participate in the write fence, never in the set owned for rollback.
type baseManagerPlan struct {
	choice roleStaffingInput
	config *store.CreateAgentConfig
	saved  store.StaffingSelection
}

func (h *Handler) baseManagerDigest(ctx context.Context, req createWorkspaceRequest) (string, error) {
	if h.workspaceStore == nil || h.workspaceTaskStore == nil {
		return "", errBaseManager
	}
	choice, saved, err := h.resolveBaseManager(ctx, req.BaseManager, groupManagerRoleID)
	if err != nil {
		return "", err
	}
	plan := &baseManagerPlan{choice: choice, saved: saved}
	team := deferredGroupTeam(req.Name)
	if choice.Mode == roleStaffingModeCreate {
		plan.config, _ = h.templateAgentCreateConfig(roleStaffedSpec(team.Agents[0], choice))
		if plan.config == nil || plan.config.Model != choice.Model || plan.config.LLMProvider != choice.Provider {
			return "", errBaseManager
		}
	}
	if op := creationOperationFrom(ctx); op != nil {
		op.baseManager = plan
	}
	return digestJSON([]any{team, choice, plan.config, saved.Witness})
}

// A role on the primary row is not enough for setup or chat. Once the
// folder exists, bind the same reviewed profile locally under its source
// guard. An interrupted copy stays attached to the original operation.
func (h *Handler) saveBaseManager(ctx context.Context, ws *session.Workspace, sources []store.StaffingSelection, interest string) error {
	if len(sources) != 1 || len(ws.AgentInstances) != 1 || sources[0].Name != ws.AgentInstances[0].Name || h.workspaceStore == nil {
		return errBaseManager
	}
	err := h.updateOrdinaryRoleWithSources(ctx, ws.ID, sources, func(current *workspace.Workspace) error {
		if guideInstance(current, ws.OwnerUserID) != ws.AgentInstances[0].ID || current.EntryAgentName() != sources[0].Name {
			return errBaseManager
		}
		return nil
	})
	if err != nil {
		return err
	}
	live, err := h.workspaceTaskStore.Get(ws.ID)
	if err != nil {
		return err
	}
	if interest != "" && isInterestBase(live, ws.OwnerUserID) {
		if err := h.saveCollection(ctx, live, baseCollection{Interest: interest}); err != nil {
			return err
		}
	}
	_, err = h.readBaseGuide(ctx, live, ws.OwnerUserID)
	return err
}

func (h *Handler) seedBaseManager(ctx context.Context, w http.ResponseWriter, ws *session.Workspace) (seedAgentsResult, bool) {
	var seed seedAgentsResult
	op := creationOperationFrom(ctx)
	if op == nil || !op.claimed || op.baseManager == nil || ws.ID == "" {
		refuseBaseManager(w)
		return seed, false
	}
	plan := op.baseManager
	if plan.config != nil {
		plan.config.WorkspaceManager = &agent.WorkspaceManagerProvenance{WorkspaceID: ws.ID}
		if err := h.createSeededProfile(ctx, &seed, plan.choice.Name, plan.config); err != nil {
			op.baseRolledBack = len(h.rollbackSeededAgents(seed)) == 0
			refuseBaseManager(w)
			return seed, false
		}
	}
	attachRoleStaffedAgent(ws, plan.choice, groupManagerRoleID)
	setWorkspaceEntryAgent(ws, plan.choice.Name)
	seed.EntrySet = true
	return seed, true
}
