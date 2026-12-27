package sessionhttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/johnjallday/ori-agent/internal/agent"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/store"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspaceroles"
)

// assistantRoleUnstaffer clears one role on an assistant-program workspace.
// Injected by the server for the same reason as the staffer: the session
// package holds no dependency on the setup journey.
type assistantRoleUnstaffer func(ctx context.Context, workspaceID, roleID string) error

// SetAssistantRoleUnstaffer supplies the per-role clear callback.
func (h *Handler) SetAssistantRoleUnstaffer(clear func(ctx context.Context, workspaceID, roleID string) error) {
	h.assistantRoleUnstaffer = clear
}

// HireDefaultModelRefusal is why the model a role's Create chose could not
// become Ori's default model. Nothing is hired after one.
type HireDefaultModelRefusal struct {
	Status  int
	Code    string
	Message string
}

func (r *HireDefaultModelRefusal) Error() string { return r.Message }

// SetHireDefaultModel wires the save behind a role Create that asked for a
// model because Ori had none (hire-asks-for-model): it saves the chosen model
// as Ori's default model with the checks a Settings save makes, changes
// nothing when a default is already set, and returns a
// *HireDefaultModelRefusal when the model cannot be saved.
func (h *Handler) SetHireDefaultModel(save func(provider, model, reasoningEffort string) error) {
	h.hireDefaultModel = save
}

// roleFillRequest is the body of a role fill: the role's staffing, the look
// request, and whether the dialog asked for the model because Ori had no
// default model, so the chosen one becomes it.
type roleFillRequest struct {
	hireLookRequested
	SaveDefaultModel bool `json:"save_default_model,omitempty"`
}

// saveRoleDefaultModel saves a Create's model as Ori's default model before
// anything is created, so a hire whose default cannot be saved does not go
// through half-done. It writes the refusal and returns false when the fill
// must stop.
func (h *Handler) saveRoleDefaultModel(w http.ResponseWriter, item roleStaffingInput) bool {
	if h.hireDefaultModel == nil {
		return true
	}
	err := h.hireDefaultModel(item.Provider, item.Model, item.ReasoningEffort)
	if err == nil {
		return true
	}
	var refusal *HireDefaultModelRefusal
	if errors.As(err, &refusal) && refusal.Status > 0 {
		_ = orihttp.RespondAPIError(w, refusal.Status, orihttp.NewAPIError(refusal.Code, refusal.Message))
		return false
	}
	_ = orihttp.RespondInternalError(w, "Ori could not save its default model, so nothing was hired. Try again.")
	return false
}

// PutWorkspaceRole handles PUT /api/workspaces/{workspaceID}/roles/{roleID}:
// fill one role, by creating an agent for it or by assigning one the user
// already has (FR53).
//
// Filling from the workspace takes effect immediately — there is no separate
// review-then-commit for the user to work through (FR36). The staffing adapter
// still runs its own Review/Commit pair underneath for an assistant-program
// blueprint, so there remains exactly one code path that binds a role (FR54).
func (h *Handler) PutWorkspaceRole(w http.ResponseWriter, r *http.Request) {
	workspaceID, roleID, ok := workspaceRolePath(w, r)
	if !ok {
		return
	}
	// Decoded straight into the shared input so a field added to the wire
	// format reaches this endpoint too. Re-listing them here is what dropped
	// the Create form's system prompt on the way through. The look request
	// rides beside it (hire-starts-look).
	var body roleFillRequest
	if !orihttp.ParseJSONBody(w, r, &body) {
		return
	}
	request := body.roleStaffingInput
	if request.Recommendation != "" {
		respondStaffingReviewChanged(w)
		return
	}
	request.RoleID = roleID
	staffing, err := normalizeRoleStaffing([]roleStaffingInput{request})
	if err != nil {
		_ = orihttp.RespondBadRequest(w, err.Error())
		return
	}
	current, err := h.workspaceTaskStore.Get(workspaceID)
	if err != nil || current == nil {
		_ = orihttp.RespondNotFound(w, "Workspace not found")
		return
	}
	// First steps can fill only the exact Base role reviewed at this HQ.
	// Keep ordinary Team edits and legacy onboarding on their own contracts.
	if hq := r.Header.Get("X-Ori-Discovery-HQ"); hq != "" {
		owner, err := h.creationOperationOwner(r.Context())
		row, readErr := h.store.GetWorkspace(r.Context(), workspaceID)
		if err != nil || readErr != nil || row == nil || row.OwnerUserID != owner || !h.discoveryOwner(r.Context(), owner, hq) {
			_ = orihttp.RespondConflict(w, "Review the Base from your current Personal HQ.")
			return
		}
		kind := h.discoveryGroup(r.Context(), row).Kind
		baseManager := kind == "base" && roleID == groupManagerRoleID && current.SharedData[creationOperationIDKey] == r.Header.Get("X-Ori-Base-Operation")
		musicManager := kind == "music" && roleID == "portfolio_manager"
		if !baseManager && !musicManager {
			_ = orihttp.RespondConflict(w, "The Base or its manager role changed. Review the current team.")
			return
		}
		if choice := staffing[roleID]; choice.Mode != roleStaffingModeCreate || h.journeyModels == nil || !h.welcomeModel(r.Context(), choice) {
			_ = orihttp.RespondConflict(w, "The selected model is unavailable. Review the team again.")
			return
		}
	}
	if seat := agentworkspace.SeparateCatalogRole(current.GetAssistantProjectLink()); seat != "" && roleID == seat {
		_ = orihttp.RespondConflict(w, "Review the Base assistant on the Catalog page.")
		return
	}
	// A role already filled is replaced by clearing it first, so "fill" never
	// silently attaches a second agent to one slot.
	if holder := currentRoleHolder(current, roleID); holder != "" {
		_ = orihttp.RespondConflict(w, fmt.Sprintf("%q already fills this role. Clear it first.", holder))
		return
	}
	// The dialog asked for the model because Ori had no default model: the
	// one chosen becomes it before anything is created (hire-asks-for-model).
	// An assigned agent keeps its own model and asks nothing.
	if item := staffing[roleID]; body.SaveDefaultModel && item.Mode == roleStaffingModeCreate {
		// The name clash the fill would refuse is refused first, so a dialog
		// the owner has to correct does not save the default on the way.
		if _, exists := h.agentStore.GetAgent(item.Name); exists {
			_ = orihttp.RespondConflict(w, fmt.Sprintf("you already have an agent named %q; rename this one or assign the agent you have", item.Name))
			return
		}
		if !h.saveRoleDefaultModel(w, item) {
			return
		}
	}

	if h.workspaceIsAssistantProgram(current) {
		item := staffing[roleID]
		fills := []RoleStaffingFill{{
			RoleID: item.RoleID, Mode: item.Mode, Name: item.Name,
			Provider: item.Provider, Model: item.Model, ReasoningEffort: item.ReasoningEffort,
			Appearance: item.Appearance,
		}}
		if h.assistantWorkspaceRoleStaffer == nil {
			_ = orihttp.RespondInternalError(w, "Role staffing is unavailable")
			return
		}
		if err := h.assistantWorkspaceRoleStaffer(r.Context(), workspaceID, fills); err != nil {
			logger.Warn("Filling a workspace role failed",
				logger.Fields{"workspace_id": workspaceID, "role_id": roleID, "error": err})
			_ = orihttp.RespondConflict(w, "That role could not be filled; reload and try again.")
			return
		}
		h.respondWorkspaceRoster(w, workspaceID)
		return
	}

	look := h.beginHireLook(r, current, body.Look)
	if err := h.fillOrdinaryWorkspaceRole(current, staffing[roleID]); err != nil {
		look.cancel()
		_ = orihttp.RespondConflict(w, err.Error())
		return
	}
	// The role is saved. A hire that gave the workspace its lead now starts
	// the look at its linked folders that have had none; nothing here can fail
	// or undo the hire (hire-starts-look PRD 6, 16).
	started := look.start()
	h.respondWorkspaceRosterWith(w, workspaceID, map[string]any{"looks_started": started})
}

// DeleteWorkspaceRole handles DELETE /api/workspaces/{workspaceID}/roles/{roleID}.
//
// Clearing a role UNBINDS it. The agent definition is never deleted, whether it
// was created for this role or assigned from the user's own agents (FR8, FR66);
// it stays on /agents and can fill this or another role again.
func (h *Handler) DeleteWorkspaceRole(w http.ResponseWriter, r *http.Request) {
	workspaceID, roleID, ok := workspaceRolePath(w, r)
	if !ok {
		return
	}
	current, err := h.workspaceTaskStore.Get(workspaceID)
	if err != nil || current == nil {
		_ = orihttp.RespondNotFound(w, "Workspace not found")
		return
	}
	if h.workspaceIsAssistantProgram(current) {
		if h.assistantRoleUnstaffer == nil {
			_ = orihttp.RespondInternalError(w, "Role staffing is unavailable")
			return
		}
		if err := h.assistantRoleUnstaffer(r.Context(), workspaceID, roleID); err != nil {
			logger.Warn("Clearing a workspace role failed",
				logger.Fields{"workspace_id": workspaceID, "role_id": roleID, "error": err})
			_ = orihttp.RespondConflict(w, "That role could not be cleared; reload and try again.")
			return
		}
		h.respondWorkspaceRoster(w, workspaceID)
		return
	}
	if err := h.clearOrdinaryWorkspaceRole(current, roleID, r.URL.Query().Get("missing_manager") == "1"); err != nil {
		_ = orihttp.RespondConflict(w, err.Error())
		return
	}
	h.respondWorkspaceRoster(w, workspaceID)
}

// fillOrdinaryWorkspaceRole staffs one role on an ordinary blueprint workspace.
// The agent definition is created (or, for an assign, left exactly as it is)
// and the attachment records which role it fills.
func (h *Handler) fillOrdinaryWorkspaceRole(current *agentworkspace.Workspace, requested roleStaffingInput) error {
	return h.fillReviewedRole(current, requested, nil)
}

// The welcome review pins a saved definition to what the person saw, not
// whatever profile happens to hold that name when the request arrives.
func (h *Handler) fillReviewedRole(current *agentworkspace.Workspace, requested roleStaffingInput, review *welcomeReview) error {
	managerSlot, legacy := h.managerSlot(current)
	var tpl projecttemplates.Template
	var err error
	groupManager := hasDeferredGroupManager(current)
	if groupManager {
		if currentRoleHolder(current, groupManagerRoleID) != "" {
			return fmt.Errorf("this group already has a manager")
		}
		tpl = deferredGroupTeam(current.Name)
	} else if managerSlot {
		tpl = h.storedBlankWorkspaceTeam(current)
	} else {
		provenance := h.workspaceTemplateProvenance(current)
		switch {
		case provenance == nil || strings.TrimSpace(provenance.TemplateID) == "":
			return fmt.Errorf("this workspace declares no blueprint roles")
		case provenance.TemplateID == blankWorkspaceTemplateID:
			tpl = h.storedBlankWorkspaceTeam(current)
		default:
			tpl, err = h.resolveProjectTemplate(provenance.TemplateID, "")
			if err != nil {
				return fmt.Errorf("this workspace's blueprint could not be read")
			}
		}
	}
	roleIDs := projecttemplates.AgentRoleIDs(tpl.Agents)
	index := -1
	for i, id := range roleIDs {
		if id == requested.RoleID {
			index = i
			break
		}
	}
	if index < 0 {
		return fmt.Errorf("this blueprint does not declare the role %q", requested.RoleID)
	}
	spec := tpl.Agents[index]

	snapshot := store.ReadStaffingSnapshot(context.Background(), h.agentStore)
	profile, exists := h.agentStore.GetAgent(requested.Name)
	var seed seedAgentsResult
	var sources []store.StaffingSelection
	if requested.Mode == roleStaffingModeAssign {
		if !exists {
			return fmt.Errorf("the agent %q no longer exists", requested.Name)
		}
		if review != nil && !h.welcomeSelection(snapshot, requested.Name, review.Revision) {
			return fmt.Errorf("that saved agent changed; review your team again")
		}
		if groupManager && profile.WorkspaceManager != nil && !profile.WorkspaceManager.ManagesWorkspace(current.ID) {
			return fmt.Errorf("that manager belongs to another workspace")
		}
		for _, profile := range snapshot.Profiles {
			if profile.Name == requested.Name {
				sources = append(sources, store.StaffingSelection{Name: profile.Name, Witness: profile.Witness})
				break
			}
		}
	} else {
		if exists && review == nil {
			return fmt.Errorf("you already have an agent named %q; rename this one or assign the agent you have", requested.Name)
		}
		config, _ := h.templateAgentCreateConfig(roleStaffedSpec(spec, requested))
		if groupManager || isBlankManagerSpec(tpl, index) {
			// A new manager belongs to the one workspace that hired it.
			config.WorkspaceManager = &agent.WorkspaceManagerProvenance{WorkspaceID: current.ID}
		}
		if review != nil {
			sources, err = h.prepareWelcomeProfile(context.Background(), current, requested.Name, "", config)
			if err != nil {
				return fmt.Errorf("check whether %q is already in Agents before retrying", requested.Name)
			}
		} else {
			if err := h.createSeededProfile(context.Background(), &seed, requested.Name, config); err != nil {
				h.rollbackSeededAgents(seed)
				return fmt.Errorf("agent %q could not be created", requested.Name)
			}
			sources = seed.OwnedSources
		}
	}

	source := agentworkspace.RoleSourceCreated
	if requested.Mode == roleStaffingModeAssign {
		source = agentworkspace.RoleSourceAssigned
	}
	err = h.updateOrdinaryRoleWithSources(context.Background(), current.ID, sources, func(ws *agentworkspace.Workspace) error {
		if ws.OwnerUserID != current.OwnerUserID || currentRoleHolder(ws, requested.RoleID) != "" || ws.Status == agentworkspace.StatusTrashed || ws.Status == agentworkspace.StatusMissing {
			return fmt.Errorf("this role changed; reload its current team")
		}
		if review != nil {
			if !manualWorkspace(ws) || !review.matches(ws) {
				return fmt.Errorf("this workspace changed; check its team")
			}
			ws.SetSharedData(managerReceipt, review.RequestID)
		}
		if groupManager && !hasDeferredGroupManager(ws) {
			return fmt.Errorf("the group manager changed; reload its current team")
		}
		if isBlankManagerSpec(tpl, index) && workspaceroles.Build(managerRosterInput(ws, legacy)).FilledCount != 0 {
			return fmt.Errorf("this workspace already has a project lead")
		}
		instances := ws.GetAgentInstances()
		for i := range instances {
			if strings.EqualFold(strings.TrimSpace(instances[i].Name), requested.Name) {
				if instances[i].RoleID != "" {
					return fmt.Errorf("this agent already fills a role here")
				}
				instances[i].RoleID = requested.RoleID
				instances[i].RoleSource = source
				ws.AgentInstances = instances
				if index == 0 {
					return ws.SetEntryAgentName(requested.Name)
				}
				return nil
			}
		}
		instance := agentworkspace.AgentInstancesFromNames(requested.Name)[0]
		instance.Role = spec.Name
		if label := strings.TrimSpace(spec.HostRoleLabel); label != "" {
			instance.Role = label
		}
		instance.RoleID = requested.RoleID
		instance.RoleSource = source
		ws.AgentInstances = append(instances, instance)
		// The primary role's holder is the entry agent; any other role only
		// takes the slot when nothing holds it yet (D3).
		if index == 0 || strings.TrimSpace(ws.EntryAgentName()) == "" {
			return ws.SetEntryAgentName(requested.Name)
		}
		return nil
	})
	if err != nil {
		if review != nil {
			return fmt.Errorf("check Agents and the current team; retry with the same details to finish an interrupted hire")
		}
		// Undo exactly what this request made. An assigned agent is the user's
		// own and is never rolled back.
		h.rollbackSeededAgents(seed)
		return fmt.Errorf("the role could not be filled")
	}
	return nil
}

// clearOrdinaryWorkspaceRole unbinds a role and detaches its agent. The
// definition is untouched.
func (h *Handler) clearOrdinaryWorkspaceRole(current *agentworkspace.Workspace, roleID string, missingOnly bool) error {
	managerSlot, legacy := h.managerSlot(current)
	groupManager := roleID == groupManagerRoleID && hasDeferredGroupManager(current)
	holder := func(ws *agentworkspace.Workspace) string {
		if groupManager {
			return currentRoleHolder(ws, roleID)
		}
		if managerSlot && roleID == blankManagerRoleID {
			return workspaceroles.Build(managerRosterInput(ws, legacy)).EntryAgentName
		}
		return ""
	}
	var expectedMissing string
	if missingOnly {
		expectedMissing = holder(current)
		if expectedMissing == "" || !h.NeedsManagerSetup(current) {
			return fmt.Errorf("the manager role changed; reload its current team")
		}
	}
	cleared := false
	err := h.workspaceTaskStore.Update(current.ID, func(ws *agentworkspace.Workspace) error {
		// Older attachments can hold the primary slot without recording its ID.
		managerHolder := holder(ws)
		if missingOnly && (managerHolder == "" || managerHolder != expectedMissing) {
			return fmt.Errorf("the missing manager changed")
		}
		kept := make([]agentworkspace.AgentInstance, 0, len(ws.GetAgentInstances()))
		removedName := ""
		for _, instance := range ws.GetAgentInstances() {
			// A Blank workspace's lead recorded under an earlier derived role
			// id is shown in the manager slot, so clearing that slot clears it.
			isManager := managerHolder != "" && strings.EqualFold(instance.Name, managerHolder) &&
				(instance.RoleID == "" || isLegacyBlankRoleID(instance.RoleID))
			if strings.EqualFold(strings.TrimSpace(instance.RoleID), roleID) || isManager {
				removedName = instance.Name
				cleared = true
				continue
			}
			kept = append(kept, instance)
		}
		if !cleared {
			return nil
		}
		removedEntry := strings.EqualFold(ws.EntryAgentName(), removedName)
		ws.AgentInstances = kept
		if removedEntry {
			next := ""
			if len(kept) > 0 && managerHolder == "" {
				next = kept[0].Name
			}
			return ws.SetEntryAgentName(next)
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("the role could not be cleared")
	}
	if !cleared {
		return fmt.Errorf("that role is already empty")
	}
	return nil
}

func currentRoleHolder(current *agentworkspace.Workspace, roleID string) string {
	for _, instance := range current.GetAgentInstances() {
		if strings.EqualFold(strings.TrimSpace(instance.RoleID), roleID) {
			return instance.Name
		}
	}
	return ""
}

func (h *Handler) workspaceIsAssistantProgram(current *agentworkspace.Workspace) bool {
	return current.GetAssistantProjectLink() != nil || current.GetAssistantProgramState() != nil
}

// respondWorkspaceRoster returns the roster as it now stands, so the caller
// renders the committed truth rather than its own optimistic guess.
func (h *Handler) respondWorkspaceRoster(w http.ResponseWriter, workspaceID string) {
	h.respondWorkspaceRosterWith(w, workspaceID, nil)
}

// respondWorkspaceRosterWith is respondWorkspaceRoster with more fields beside
// the roster.
func (h *Handler) respondWorkspaceRosterWith(w http.ResponseWriter, workspaceID string, extra map[string]any) {
	current, err := h.workspaceTaskStore.Get(workspaceID)
	if err != nil || current == nil {
		_ = orihttp.RespondInternalError(w, "Workspace could not be read back")
		return
	}
	out := map[string]any{"roles": h.buildWorkspaceRoster(current)}
	for key, value := range extra {
		out[key] = value
	}
	_ = orihttp.RespondSuccess(w, out)
}

func workspaceRolePath(w http.ResponseWriter, r *http.Request) (string, string, bool) {
	workspaceID := strings.TrimSpace(r.PathValue("workspaceID"))
	roleID := strings.ToLower(strings.TrimSpace(r.PathValue("roleID")))
	if workspaceID == "" || roleID == "" {
		_ = orihttp.RespondBadRequest(w, "workspace id and role id are required")
		return "", "", false
	}
	return workspaceID, roleID, true
}
