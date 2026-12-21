package sessionhttp

import (
	"context"
	"fmt"
	"sort"
	"strings"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/projectstaffing"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/session"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// seedRoleStaffedAgents fills exactly the roles the user chose on an ordinary
// blueprint, and nothing else. A role left empty creates no agent and attaches
// nothing — the whole point of the vacancy model.
//
// It is the counterpart of seedTemplateAgents, which creates the blueprint's
// entire roster. Both attach agents to the workspace record before it is
// persisted, so creation stays atomic.
//
// Rollback discipline (FR51): only a CREATE records its name in OwnedNames. An
// assigned agent is one the user already had, and deleting it to unwind a
// failed create is the single unrecoverable failure this path could cause.
func (h *Handler) seedRoleStaffedAgents(
	ctx context.Context,
	ws *session.Workspace,
	tpl projecttemplates.Template,
	staffing map[string]roleStaffingInput,
) (seedAgentsResult, error) {
	var result seedAgentsResult
	if h == nil || h.agentStore == nil || ws == nil {
		return result, fmt.Errorf("agent storage is unavailable")
	}
	if len(staffing) == 0 {
		return result, nil
	}

	roleIDs := projecttemplates.AgentRoleIDs(tpl.Agents)
	specByRole := make(map[string]projecttemplates.AgentSpec, len(tpl.Agents))
	primaryRole := ""
	for index, spec := range tpl.Agents {
		specByRole[roleIDs[index]] = spec
		if index == 0 {
			primaryRole = roleIDs[index]
		}
	}
	// A role id the blueprint no longer declares means the template changed
	// between the wizard drawing the roster and this request. Refuse rather
	// than create an agent bound to a slot that does not exist.
	for roleID := range staffing {
		if _, declared := specByRole[roleID]; !declared {
			return result, fmt.Errorf("this blueprint no longer declares the role %q; reopen the blueprint and choose again", roleID)
		}
	}

	// Declaration order, so the entry agent resolves the same way it always
	// has and the created agents land in a predictable order.
	for index, spec := range tpl.Agents {
		roleID := roleIDs[index]
		requested, filled := staffing[roleID]
		if !filled {
			continue
		}
		_, exists := h.agentStore.GetAgent(requested.Name)
		switch requested.Mode {
		case roleStaffingModeAssign:
			if !exists {
				return result, fmt.Errorf("the agent %q assigned to %q no longer exists", requested.Name, spec.Name)
			}
			result.ReuseNotices = append(result.ReuseNotices, fmt.Sprintf(
				"Assigned your saved agent %q to %s — its own prompt, model, and tools are used.",
				requested.Name, spec.Name))
		default:
			if exists {
				return result, fmt.Errorf("you already have an agent named %q; rename this one or assign the agent you have", requested.Name)
			}
			config, _ := h.templateAgentCreateConfig(roleStaffedSpec(spec, requested))
			if op := creationOperationFrom(ctx); op != nil && op.project != nil {
				card := op.project.offer
				if requested.Name != card.Manager || config.Model != card.Model || config.LLMProvider != card.Provider {
					return result, session.ErrProjectChanged
				}
			}
			if descriptor, reviewed := assistantSetupCreationFromContext(ctx); reviewed && descriptor.ProfileConfigDigests != nil {
				digest, err := digestJSON(config)
				if err != nil || digest != descriptor.ProfileConfigDigests[requested.Name] {
					return result, fmt.Errorf("the reviewed configuration changed before the agent could be created; review the team again")
				}
			}
			if provenance := assistantSetupAgentProvenance(ctx, requested.Name); provenance != nil {
				config.AssistantSetup = provenance
			}
			// The digest above covers the reviewed configuration; the manager
			// binding is the create operation's own fact and is added after it.
			if isBlankManagerSpec(tpl, index) && strings.TrimSpace(ws.ID) != "" {
				config.WorkspaceManager = &agent.WorkspaceManagerProvenance{WorkspaceID: ws.ID}
			}
			if err := h.createSeededProfile(ctx, &result, requested.Name, config); err != nil {
				return result, fmt.Errorf("agent %q could not be created: %w", requested.Name, err)
			}
			if !spec.Tools.IsEmpty() {
				result.Created = append(result.Created, createdAgent{Name: requested.Name, Tools: spec.Tools})
			}
		}
		attachRoleStaffedAgent(ws, requested, roleID)
	}

	// Entry agent resolves primary-first, then the first filled role in
	// declaration order, so a workspace with agents in it is never dead just
	// because its primary slot is empty (D3).
	if entry := roleStaffedEntryAgent(tpl, roleIDs, staffing, primaryRole); entry != "" {
		setWorkspaceEntryAgent(ws, entry)
		result.EntrySet = true
	}
	return result, nil
}

// roleStaffedSpec applies the user's per-role choices on top of the blueprint's
// spec. The blueprint supplies the defaults — its prompt, model, tools — and each
// field the user actually edited overrides one.
//
// The prompt matters most: the Create form shows the blueprint's, and an edit
// there has to survive to the created agent. It used to be collected and
// dropped, so the blueprint's prompt won no matter what the user typed.
func roleStaffedSpec(spec projecttemplates.AgentSpec, requested roleStaffingInput) projecttemplates.AgentSpec {
	spec.Name = requested.Name
	if requested.Provider != "" || requested.Model != "" {
		spec.Provider = requested.Provider
		spec.Model = requested.Model
	}
	if requested.SystemPrompt != "" {
		spec.SystemPrompt = requested.SystemPrompt
	}
	spec.ReasoningEffort = requested.ReasoningEffort
	// A staged face replaces whatever the blueprint declared, the same way an
	// edited prompt does. Already validated by normalizeRoleStaffing.
	if requested.Appearance != nil {
		spec.Appearance = requested.Appearance.Clone()
	}
	return spec
}

func attachRoleStaffedAgent(ws *session.Workspace, requested roleStaffingInput, roleID string) {
	attachWorkspaceSpecialist(ws, requested.Name)
	source := agentworkspace.RoleSourceCreated
	if requested.Mode == roleStaffingModeAssign {
		source = agentworkspace.RoleSourceAssigned
	}
	// The binding lives on the attachment, so the workspace roster can report
	// which slot each agent holds without re-deriving it from names.
	for i := range ws.AgentInstances {
		if strings.EqualFold(strings.TrimSpace(ws.AgentInstances[i].Name), requested.Name) {
			ws.AgentInstances[i].RoleID = roleID
			ws.AgentInstances[i].RoleSource = source
			break
		}
	}
}

func roleStaffedEntryAgent(
	tpl projecttemplates.Template,
	roleIDs []string,
	staffing map[string]roleStaffingInput,
	primaryRole string,
) string {
	if primary, filled := staffing[primaryRole]; filled {
		return primary.Name
	}
	for index := range tpl.Agents {
		if requested, filled := staffing[roleIDs[index]]; filled {
			return requested.Name
		}
	}
	return ""
}

type workspaceTeamCompletionRole struct {
	RoleID string `json:"role_id"`
	Label  string `json:"label"`
}

type workspaceTeamCompletionAction struct {
	Label string `json:"label"`
	Href  string `json:"href"`
}

type workspaceTeamCompletion struct {
	State                     string                        `json:"state"`
	WorkspaceID               string                        `json:"workspace_id"`
	TeamStaffed               bool                          `json:"team_staffed"`
	AppliedRoleIDs            []string                      `json:"applied_role_ids"`
	MissingRequiredRoles      []workspaceTeamCompletionRole `json:"missing_required_roles"`
	RequestedUnappliedRoleIDs []string                      `json:"requested_unapplied_role_ids"`
	Action                    workspaceTeamCompletionAction `json:"action"`
}

func (h *Handler) observeAssistantTeamCompletion(workspaceID, workspaceSlug string, requested []roleStaffingInput) *workspaceTeamCompletion {
	result := &workspaceTeamCompletion{
		State: "unknown", WorkspaceID: workspaceID,
		AppliedRoleIDs: []string{}, MissingRequiredRoles: []workspaceTeamCompletionRole{},
		RequestedUnappliedRoleIDs: []string{},
		Action: workspaceTeamCompletionAction{
			Label: "Complete team setup",
			Href:  "/workspaces/" + workspaceSlug,
		},
	}
	if h == nil || h.workspaceTaskStore == nil {
		return result
	}
	current, err := h.workspaceTaskStore.Get(workspaceID)
	if err != nil || current == nil {
		return result
	}
	roster := h.buildWorkspaceRoster(current)
	requestedIDs := make(map[string]struct{}, len(requested))
	for _, item := range requested {
		requestedIDs[strings.ToLower(strings.TrimSpace(item.RoleID))] = struct{}{}
	}
	observedRequested := make(map[string]struct{}, len(requestedIDs))
	for _, role := range roster.Roles {
		if role.Required && role.State != "filled" {
			result.MissingRequiredRoles = append(result.MissingRequiredRoles, workspaceTeamCompletionRole{
				RoleID: role.RoleID, Label: role.Label,
			})
		}
		if _, wanted := requestedIDs[role.RoleID]; wanted && role.State == "filled" && role.Agent != nil {
			observedRequested[role.RoleID] = struct{}{}
			result.AppliedRoleIDs = append(result.AppliedRoleIDs, role.RoleID)
		}
	}
	for roleID := range requestedIDs {
		if _, applied := observedRequested[roleID]; !applied {
			result.RequestedUnappliedRoleIDs = append(result.RequestedUnappliedRoleIDs, roleID)
		}
	}
	sort.Strings(result.AppliedRoleIDs)
	sort.Strings(result.RequestedUnappliedRoleIDs)
	result.TeamStaffed = len(result.MissingRequiredRoles) == 0
	if result.TeamStaffed && len(result.RequestedUnappliedRoleIDs) == 0 {
		result.State = "complete"
		result.Action = workspaceTeamCompletionAction{}
	} else {
		result.State = "incomplete"
	}
	return result
}

// staffAssistantRoles commits the roles the user filled on an assistant-program
// blueprint, through the staffing adapter's ordinary Review/Commit pair.
//
// It returns a WARNING rather than failing the request: the workspace exists by
// now, and tearing it down because one role could not be staffed would be worse
// than handing the user a workspace whose roster still shows that role empty —
// which is exactly the state the roster is built to explain and to fix.
//
// With reviewed set (the strict wizard's reviewed create), the required roles
// the user left empty are filled too: the review listed them, so the create
// makes them. They commit after the user's own fills, so a role the host could
// not fill never costs the user a choice they made.
func (h *Handler) staffAssistantRoles(ctx context.Context, workspaceID string, items []roleStaffingInput, reviewed *projectstaffing.Grant) string {
	if h == nil || h.assistantRoleStaffer == nil || (len(items) == 0 && reviewed == nil) {
		return ""
	}
	staffing, err := normalizeRoleStaffing(items)
	if err != nil {
		return err.Error()
	}
	fills := make([]RoleStaffingFill, 0, len(staffing))
	explicit := make(map[string]bool, len(staffing))
	for _, item := range staffing {
		explicit[item.RoleID] = true
		fills = append(fills, RoleStaffingFill{
			RoleID: item.RoleID, Mode: item.Mode, Name: item.Name,
			Provider: item.Provider, Model: item.Model, ReasoningEffort: item.ReasoningEffort,
			Appearance: item.Appearance,
		})
	}
	warning := ""
	staff := func(tx *projectstaffing.Tx) {
		auto := h.autoRoleFills(tx, workspaceID, explicit, reviewed)
		warning = h.staffRoleBatches(ctx, tx, workspaceID, fills, auto)
	}
	if h.projectStaffing == nil {
		staff(nil)
		return warning
	}
	// One turn of the Home's staffing lock: decide, staff and record together.
	_ = h.projectStaffing.WithHome(h.projectStaffing.HomeOf(workspaceID), func(tx *projectstaffing.Tx) error {
		staff(tx)
		return nil
	})
	return warning
}

func (h *Handler) staffRoleBatches(ctx context.Context, tx *projectstaffing.Tx, workspaceID string, fills, auto []RoleStaffingFill) string {
	warning := ""
	for _, batch := range [][]RoleStaffingFill{fills, auto} {
		if len(batch) == 0 {
			continue
		}
		// Deterministic order so a failure is reproducible and the created
		// agents land in a stable sequence.
		sort.Slice(batch, func(i, j int) bool { return batch[i].RoleID < batch[j].RoleID })
		if err := h.assistantRoleStaffer(ctx, workspaceID, batch); err != nil {
			logger.Warn("Assistant role staffing failed after workspace creation",
				logger.Fields{"workspace_id": workspaceID, "error": err})
			warning = "some roles could not be staffed; fill them from the workspace roster"
		}
	}
	if len(auto) > 0 && tx != nil {
		// Records the shared agent this create made, so the Home's next project
		// binds it instead of making another.
		if err := tx.Settle(workspaceID); err != nil {
			logger.Warn("The created workspace's shared agent was not recorded",
				logger.Fields{"workspace_id": workspaceID, "error": err.Error()})
		}
	}
	return warning
}

// respondRoleStaffingError rolls back what this request created and reports the
// failure. Nothing the user already owned is touched.
func (h *Handler) respondRoleStaffingError(seed seedAgentsResult, err error) []string {
	cleanupErrors := h.rollbackSeededAgents(seed)
	logger.Warn("Role staffing failed during workspace creation",
		logger.Fields{"error": err, "cleanup_errors": cleanupErrors})
	return cleanupErrors
}
