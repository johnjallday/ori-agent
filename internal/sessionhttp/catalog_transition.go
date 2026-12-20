package sessionhttp

import (
	"context"
	"reflect"
	"strings"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The normalized Studio v1 declaration from the reviewed 0.14.2 release.
// Do not reinterpret arbitrary old pins or replace immutable creation evidence
// with a current plugin generation. Song v12's declaration is unchanged.
const reviewedStudioV1Digest = "1ba08221c91d33e876cdc247ffa8c87753484007206fc95f83850958f3d33628"

func (h *Handler) compatibleCatalogChild(ws *workspace.Workspace, pin workspace.AssistantProjectProviderOwner, role workspace.AssistantProgramRoleSpec) bool {
	link := ws.GetAssistantProjectLink()
	if link == nil || link.ProjectProvider == nil || len(link.ProjectRoles) != 1 {
		return false
	}
	p := *link.ProjectProvider
	if p == pin {
		return reflect.DeepEqual(link.ProjectRoles[0], role)
	}
	// The one reviewed upgrade bridge: the recorded project still proves its
	// original declaration and the *current* install proves the matching pair.
	if !p.Valid() || p.PluginID != pin.PluginID || p.BlueprintID != pin.BlueprintID || p.ProjectTeamID != pin.ProjectTeamID || p.ProjectTeamSchema != pin.ProjectTeamSchema || p.ProjectTeamVersion != pin.ProjectTeamVersion || p.WorkspaceKind != pin.WorkspaceKind {
		return false
	}
	switch p.PluginVersion {
	case "0.14.0", "0.14.1", "0.14.2":
	default:
		return false
	}
	// The primary projection can omit portable provenance. Its mirror must
	// have the same link; never substitute a different folder's declaration.
	canonical, err := h.readReviewedWorkspace(ws.ID)
	if err != nil || canonical == nil || canonical.ID != ws.ID || !reflect.DeepEqual(canonical.GetAssistantProjectLink(), link) {
		return false
	}
	provenance := canonical.GetTemplateProvenance()
	if provenance == nil || provenance.GroupRequirement == nil || !reflect.DeepEqual(provenance.GroupRequirement.ProjectProvider, &p) ||
		!reflect.DeepEqual(provenance.AssistantProjectRoles, link.ProjectRoles) || provenance.GroupRequirement.ProjectLinkID != link.ID || provenance.GroupRequirement.HomeWorkspaceID != link.StationWorkspaceID {
		return false
	}
	if !pin.IsResource() {
		return p.BlueprintVersion == pin.BlueprintVersion && p.ProjectTeamDigest == pin.ProjectTeamDigest && reflect.DeepEqual(link.ProjectRoles[0], role)
	}
	old := link.ProjectRoles[0]
	if p.BlueprintVersion != 1 || p.ProjectTeamDigest != reviewedStudioV1Digest || old.Scope != workspace.AssistantRoleScopeProject || old.CapabilityID != "" || old.ID != role.ID {
		return false
	}
	decl := &projecttemplates.AssistantProjectDeclaration{SchemaVersion: p.ProjectTeamSchema, Version: p.ProjectTeamVersion, ID: p.ProjectTeamID, WorkspaceKind: p.WorkspaceKind,
		Home:  projecttemplates.AssistantProjectHomeReference{ProviderPluginID: "music-project-management", ProgramID: "music-producer-assistant", HomeSchemaVersion: 1, MinHomeVersion: 1, MaxHomeVersion: 1},
		Roles: []projecttemplates.AssistantProjectRole{{ID: old.ID, Label: old.Label, Description: old.Description, Required: old.Required, Primary: old.Primary, Role: old.Role, Type: old.Type, SystemPrompt: old.SystemPrompt, Skills: old.Skills}},
	}
	return projecttemplates.AssistantProjectDigest(decl) == p.ProjectTeamDigest
}

// A manually selected holder, a locally edited seat, or a profile that can no
// longer prove its original copy needs the owner's existing role controls.
// No review creates a profile, unbinds a role, or reads conversation history.
func (h *Handler) reviewPreviousCatalog(ctx context.Context, ws *workspace.Workspace, plan *catalogAssignment, b workspace.AssistantRoleBinding) bool {
	plan.Previous = b.AgentName
	if b.AgentName == "" || strings.EqualFold(b.AgentName, plan.Name) || ws.EntryAgentName() != b.AgentName || b.AgentInstanceID == "" || plan.link.ProjectBindings.StateRevision < 1 {
		return false
	}
	role := plan.link.ProjectRoles[0]
	root, ok := h.agentStore.GetAgent(b.AgentName)
	if !ok || root == nil || root.Statistics == nil || root.Statistics.CreatedAt.IsZero() {
		return false
	}
	for _, inst := range ws.GetAgentInstances() {
		if inst.ID != b.AgentInstanceID {
			continue
		}
		if root.Statistics.CreatedAt.After(inst.CreatedAt) || inst.RoleSource != workspace.RoleSourceCreated || inst.CustomInstructions != "" || inst.CatalogOnly || inst.Role != role.Label || inst.Description != role.Description || !inst.EntryPoint || inst.Name != b.AgentName || inst.RoleID != b.RoleID {
			return false
		}
		plan.previousID = inst.ID
	}
	if plan.previousID == "" {
		return false
	}
	for _, p := range store.ReadStaffingSnapshot(ctx, h.agentStore).Profiles {
		if p.Name == b.AgentName && p.Witness != "" && !p.Paused {
			plan.previousSource = store.StaffingSelection{Name: p.Name, Witness: p.Witness}
		}
	}
	if plan.previousSource.Name == "" {
		return false
	}
	return h.previousCatalogIntact(ws.ID, *plan, root)
}

func (h *Handler) previousCatalogIntact(id string, plan catalogAssignment, root *agent.Agent) bool {
	local, ok, err := h.workspaceTaskStore.GetWorkspaceAgent(id, plan.Previous)
	return err == nil && ok && local != nil && local.Status != types.AgentStatusDisabled && root != nil && root.WorkspaceManager == nil && root.AssistantSetup == nil &&
		local.Settings.SystemPrompt == plan.link.ProjectRoles[0].SystemPrompt && reflect.DeepEqual(local.Settings, root.Settings)
}

// Bind the review to the complete seat, including changes that do not bump
// the link revision. The comparison is repeated under the Studio update lock.
func catalogSeat(ws *workspace.Workspace) string {
	digest, _ := digestJSON([]any{ws.ID, ws.Name, ws.ParentID, ws.OwnerUserID, ws.Status, ws.EntryAgentName(), ws.GetAssistantProjectLink(), ws.GetAgentInstances()})
	return digest
}
