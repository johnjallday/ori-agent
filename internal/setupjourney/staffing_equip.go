package setupjourney

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// StaffingModeEquip is the third way to fill a Home role, beside create and
// bind (base-lead-is-your-manager): an attachment already on the Home takes
// the role on top of its own definition. It is not a role-endpoint mode and is
// never decoded from request JSON; only the reviewed Base set-up asks for it,
// through EquipHomeRole. See workspace.AssistantEquippedRole for what is
// recorded and how the role's instructions and skills reach the holder.
const StaffingModeEquip = "equip"

// RoleEquip names the role and the exact attachment that takes it.
type RoleEquip struct {
	RoleID          string
	AgentName       string
	AgentInstanceID string
}

// EquipHomeRole gives one declared Home role to an attachment already on the
// Home. Create and bind are untouched: this is a separate path that shares
// their lock, owner resolution, revision discipline and source fence.
//
// The attachment keeps its ID, name and node, so its tickets, conversations
// and place on the Map keep pointing at it; it takes the role's id, label and
// description, and the role's binding points at it. Nothing is written into
// the agent's definition, and its workspace copy is written only when the Home
// has none (an existing copy is the executable source here and is never
// replaced). The update is one fenced workspace write: it lands whole or not
// at all. The fence is the agent's staffing witness, so a definition changed
// on disk since Ori loaded it fails with store.ErrStaffingSourceChanged and
// nothing is written.
func (a *AssistantStaffingAdapter) EquipHomeRole(ctx context.Context, workspaceID string, equip RoleEquip) error {
	roleID := strings.ToLower(strings.TrimSpace(equip.RoleID))
	name := strings.TrimSpace(equip.AgentName)
	instanceID := strings.TrimSpace(equip.AgentInstanceID)
	if a == nil || a.profiles == nil || roleID == "" || name == "" || instanceID == "" {
		return ErrInvalid
	}
	a.mu.Lock()
	defer a.mu.Unlock()

	owner, targetScope, err := a.workspaceRoleOwner(strings.TrimSpace(workspaceID))
	if err != nil {
		return err
	}
	if targetScope != workspace.AssistantRoleScopeHome {
		return ErrInvalid
	}
	var role workspace.AssistantProgramRoleSpec
	declared := map[string]bool{}
	for _, candidate := range owner.declaration.Roles {
		if candidate.Scope != workspace.AssistantRoleScopeHome {
			continue
		}
		declared[candidate.ID] = true
		if candidate.ID == roleID {
			role = candidate
		}
	}
	if role.ID == "" {
		return ErrInvalid
	}
	target := owner.station
	if state := target.GetAssistantProgramState(); state == nil || state.Declaration == nil || (!state.Hired && len(state.Declaration.Stages) == 0) {
		return ErrInvalid
	}
	projection, malformed := a.currentScopeProjection(owner, workspace.AssistantRoleScopeHome, "")
	if malformed {
		return ErrConflict
	}
	for _, item := range projection.Roles {
		if item.RoleID == roleID && item.Configured {
			return ErrConflict
		}
	}
	// The role's skills must be there to lend, from the plugin itself for a
	// plugin-contributed Home, as a hire's grant requires.
	if !owner.homeProviderAvailable {
		return ErrConflict
	}
	requirePersonal := splitRoleRequiresPersonalSource(target, workspace.AssistantRoleScopeHome)
	for _, skill := range role.Skills {
		if !a.staffingSkillAvailable(skill, requirePersonal) {
			return ErrConflict
		}
	}
	seat, ok := equipSeat(target, instanceID, name, roleID, declared)
	if !ok {
		return ErrConflict
	}
	if _, found := a.profiles.GetAgent(name); !found {
		return ErrBoundAgentMissing
	}
	witness := ""
	for _, profile := range store.ReadStaffingSnapshot(ctx, a.profiles).Profiles {
		if profile.Name == name {
			witness = profile.Witness
			break
		}
	}
	if witness == "" {
		return store.ErrStaffingSourceChanged
	}
	identity := staffingTargetIdentity(target)
	if identity == "" {
		return ErrConflict
	}
	expectedRevision := projection.BindingRevision
	before := workspace.AssistantEquippedSeat{RoleID: seat.RoleID, Role: seat.Role, Description: seat.Description}
	err = store.WithStaffingProfiles(ctx, a.profiles, []store.StaffingSelection{{Name: name, Witness: witness}}, func(profiles map[string]*agent.Agent) error {
		profile := profiles[name]
		if profile == nil {
			return store.ErrStaffingSourceChanged
		}
		return workspace.UpdateStaffingBindings(a.workspaces, target.ID, func(current *workspace.Workspace) error {
			if current.Status == workspace.StatusTrashed || current.Status == workspace.StatusMissing || staffingTargetIdentity(current) != identity {
				return ErrConflict
			}
			state := current.GetAssistantProgramState()
			if state == nil || state.HomeBindings.StateRevision != expectedRevision {
				return workspace.ErrAssistantBindingVersionConflict
			}
			if _, already := workspace.EquippedRecord(state, roleID); already {
				return workspace.ErrAssistantBindingInvalid
			}
			for _, binding := range state.HomeBindings.Bindings {
				if binding.RoleID == roleID {
					return workspace.ErrAssistantBindingInvalid
				}
			}
			now, ok := equipSeat(current, instanceID, name, roleID, declared)
			if !ok || now.RoleID != before.RoleID || now.Role != before.Role || now.Description != before.Description {
				return ErrConflict
			}
			instances := current.GetAgentInstances()
			for i := range instances {
				if instances[i].ID == instanceID {
					instances[i].RoleID, instances[i].Role, instances[i].Description = role.ID, role.Label, role.Description
				}
			}
			current.AgentInstances = instances
			state.HomeBindings = workspace.AssistantRoleBindingSet{StateRevision: expectedRevision + 1,
				Bindings: append(state.HomeBindings.Bindings, workspace.AssistantRoleBinding{RoleID: role.ID, AgentInstanceID: instanceID, AgentName: name})}
			state.HomeEquipped = append(state.HomeEquipped, workspace.AssistantEquippedRole{RoleID: role.ID, AgentInstanceID: instanceID, AgentName: name, Before: before})
			if !state.Hired {
				when := time.Now().UTC()
				state.Hired, state.HiredAt = true, &when
				state.StageID = state.Declaration.Stages[0].ID
				state.Level = 1
				state.StageEnteredAt = map[string]time.Time{state.StageID: when}
			}
			if role.Primary {
				state.PrimaryName = name
				if err := current.SetEntryAgentName(name); err != nil {
					return err
				}
			}
			current.SetAssistantProgramState(state)
			// Every bound role needs the Home's copy of its holder. A copy that
			// is already here stays exactly as it is.
			if _, exists, err := a.workspaces.GetWorkspaceAgent(target.ID, name); err != nil {
				return err
			} else if !exists {
				return a.workspaces.SaveWorkspaceAgent(target.ID, name, profile)
			}
			return nil
		})
	})
	switch {
	case err == nil:
		return nil
	case errors.Is(err, store.ErrStaffingSourceChanged):
		return store.ErrStaffingSourceChanged
	default:
		return ErrConflict
	}
}

// equipSeat finds the attachment that may take the role: the exact instance,
// under the expected name, holding no Base role yet, with no other attachment
// holding the role.
func equipSeat(ws *workspace.Workspace, instanceID, name, roleID string, declared map[string]bool) (workspace.AgentInstance, bool) {
	var seat workspace.AgentInstance
	found := false
	for _, instance := range ws.GetAgentInstances() {
		if instance.RoleID == roleID && instance.ID != instanceID {
			return workspace.AgentInstance{}, false
		}
		if instance.ID != instanceID {
			continue
		}
		if found || strings.TrimSpace(instance.Name) != name || declared[instance.RoleID] {
			return workspace.AgentInstance{}, false
		}
		seat, found = instance, true
	}
	return seat, found
}

// unequipSeat puts an equipped attachment back as it was before it took the
// role. It reports false when the record does not match the attachment.
func unequipSeat(instances []workspace.AgentInstance, record workspace.AssistantEquippedRole) bool {
	for i := range instances {
		if instances[i].ID != record.AgentInstanceID {
			continue
		}
		if !strings.EqualFold(strings.TrimSpace(instances[i].Name), strings.TrimSpace(record.AgentName)) || instances[i].RoleID != record.RoleID {
			return false
		}
		instances[i].RoleID, instances[i].Role, instances[i].Description = record.Before.RoleID, record.Before.Role, record.Before.Description
		return true
	}
	return false
}
