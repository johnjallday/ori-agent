package workspace

import (
	"strings"

	"github.com/johnjallday/ori-agent/internal/logger"
)

// A Home role can be filled three ways. Create mints a definition from the
// role; assign attaches a definition the user already has, unchanged. Equip
// (base-lead-is-your-manager) gives the role to an attachment that is already
// on the Home, most often the workspace's own manager when the workspace is set
// up as a Base in place: the same agent keeps its seat, its name, face, model,
// instructions and conversations, and takes the role on top.
//
// Nothing of the role is written into the agent's definition or its workspace
// copy. The role's instructions and skills are layered at run time, in this
// Home only, from the Home's stored declaration (EquippedHomeRole), so a plugin
// upgrade that rewrites the declaration is followed at once and clearing the
// role takes them away with nothing to undo in the agent.

// AssistantEquippedRole records one equipped Home role: which attachment holds
// it and what that attachment was before, so clearing the role restores it
// exactly. It is written in the same update as the role's HomeBindings entry.
type AssistantEquippedRole struct {
	RoleID          string                `json:"role_id"`
	AgentInstanceID string                `json:"agent_instance_id"`
	AgentName       string                `json:"agent_name"`
	Before          AssistantEquippedSeat `json:"before"`
}

// AssistantEquippedSeat is the part of an attachment that equipping changes
// and clearing the role puts back. The entry agent is the workspace's, not the
// seat's: equipping a primary role makes its holder the entry agent, and
// clearing leaves that holder there, still on the team.
type AssistantEquippedSeat struct {
	RoleID      string `json:"role_id,omitempty"`
	Role        string `json:"role,omitempty"`
	Description string `json:"description,omitempty"`
}

// EquippedRecord returns state's equip record for roleID, when the role is
// equipped rather than filled by a create or an assign.
func EquippedRecord(state *AssistantProgramState, roleID string) (AssistantEquippedRole, bool) {
	if state == nil {
		return AssistantEquippedRole{}, false
	}
	for _, record := range state.HomeEquipped {
		if record.RoleID == roleID {
			return record, true
		}
	}
	return AssistantEquippedRole{}, false
}

// EquippedHomeRole returns the declared Home role the attachment named
// agentName carries on top of its own definition in ws, when it carries one.
// Every part must agree, read from this one snapshot: the equip record, the
// role's single binding, the attachment's role id, and the role still being a
// Home role of the Home's current declaration. Anything less is no role: a
// stale or partial record never lends a role's instructions or skills.
func EquippedHomeRole(ws *Workspace, agentName string) (AssistantProgramRoleSpec, bool) {
	state := ws.GetAssistantProgramState()
	if state == nil || state.Declaration == nil || len(state.HomeEquipped) == 0 {
		return AssistantProgramRoleSpec{}, false
	}
	name := strings.TrimSpace(agentName)
	instance, ok := AgentInstanceByName(ws, name)
	if !ok || instance.ID == "" || instance.RoleID == "" {
		return AssistantProgramRoleSpec{}, false
	}
	record, ok := EquippedRecord(state, instance.RoleID)
	if !ok || record.AgentInstanceID != instance.ID || !strings.EqualFold(record.AgentName, instance.Name) {
		return AssistantProgramRoleSpec{}, false
	}
	bound := 0
	for _, binding := range state.HomeBindings.Bindings {
		if binding.RoleID != record.RoleID {
			continue
		}
		if binding.AgentInstanceID != instance.ID || !strings.EqualFold(binding.AgentName, instance.Name) {
			return AssistantProgramRoleSpec{}, false
		}
		bound++
	}
	if bound != 1 {
		return AssistantProgramRoleSpec{}, false
	}
	for _, role := range state.Declaration.Roles {
		if role.ID == record.RoleID && role.Scope == AssistantRoleScopeHome {
			role.Skills = append([]string(nil), role.Skills...)
			return role, true
		}
	}
	return AssistantProgramRoleSpec{}, false
}

// RenderEquippedRoleGuidance is the prompt section an equipped role adds to
// its holder's own instructions in this Home's chat. The role's instructions
// are the plugin's own words for the role, as a hired holder's definition
// carries them. Ticket runs leave an agent's base instructions out (a hired
// holder's role prompt does not reach them either), so they take only the
// role's skills.
func RenderEquippedRoleGuidance(role AssistantProgramRoleSpec) string {
	prompt := strings.TrimSpace(role.SystemPrompt)
	label := strings.TrimSpace(role.Label)
	if prompt == "" && label == "" {
		return ""
	}
	var b strings.Builder
	b.WriteString("# Your role in this Base")
	if label != "" {
		b.WriteString("\nIn this Base you also hold the role ")
		b.WriteString(label)
		b.WriteString(". Your own instructions above still apply; the role's instructions below govern your work for this Base. They apply only here, not in other workspaces.")
	}
	if prompt != "" {
		b.WriteString("\n\n")
		b.WriteString(prompt)
	}
	return b.String()
}

// resolveEquippedRoleSkills resolves the skills of the Home role agentName
// holds on top of its own definition in ws. A plugin-contributed Home takes
// them from installed plugins only; an unresolvable skill is left out, never
// substituted.
func (r *AgentRuntimeResolver) resolveEquippedRoleSkills(ws *Workspace, agentName string) []ResolvedSkill {
	if r == nil || r.skillResolver == nil {
		return nil
	}
	role, ok := EquippedHomeRole(ws, agentName)
	if !ok || len(role.Skills) == 0 {
		return nil
	}
	var resolved []ResolvedSkill
	var unresolved []string
	var err error
	if state := ws.GetAssistantProgramState(); state != nil && state.HomeProvider != nil {
		plugins, ok := r.skillResolver.(PluginSkillResolver)
		if !ok {
			return nil
		}
		resolved, unresolved, err = plugins.ResolvePluginSkillsByNames(role.Skills)
	} else {
		resolved, unresolved, err = r.skillResolver.ResolveSkillsByNames(role.Skills)
	}
	if err != nil {
		logger.Warn("A Base role's skills could not be resolved", logger.Fields{"workspace_id": ws.ID, "role_id": role.ID, "error": err.Error()})
		return nil
	}
	if len(unresolved) > 0 {
		logger.Warn("Some of a Base role's skills could not be resolved", logger.Fields{"workspace_id": ws.ID, "role_id": role.ID, "unresolved": unresolved})
	}
	for i := range resolved {
		resolved[i].Enabled = true
	}
	return resolved
}

// MergeRoleSkills appends role skills that the seat's own effective skills do
// not already name. The seat's own come first and win on a name collision.
func MergeRoleSkills(own, role []ResolvedSkill) []ResolvedSkill {
	if len(role) == 0 {
		return own
	}
	seen := make(map[string]struct{}, len(own))
	for _, skill := range own {
		seen[strings.ToLower(strings.TrimSpace(skill.Name))] = struct{}{}
	}
	merged := append([]ResolvedSkill(nil), own...)
	for _, skill := range role {
		key := strings.ToLower(strings.TrimSpace(skill.Name))
		if _, dup := seen[key]; dup || key == "" {
			continue
		}
		seen[key] = struct{}{}
		merged = append(merged, skill)
	}
	return merged
}
