package projectstaffing

import (
	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// VerifiedHire proves the creation behind a recorded name before another
// context uses it. An off switch is not a missing hire. A stale team, a
// workspace-only profile or a replacement of the same name is not the hire.
func (s *Service) VerifiedHire(homeID string, team Team) (string, error) {
	if s == nil || len(team.Roles) != 1 {
		return "", ErrNotShared
	}
	consent, err := s.consents.ReadFor(homeID, team.PluginID, team.BlueprintID)
	if err != nil || consent == nil {
		return "", ErrNoConsent
	}
	role, ok := consent.Role(team.Roles[0].ID)
	if !ok || len(consent.Roles) != 1 || consent.TeamDigest != team.Digest {
		return "", ErrConsentStale
	}
	name := role.AgentName
	if name == "" && role.PendingName != "" && s.holdsMarker(role.PendingName, homeID, role.RoleID, role.ReservationID) {
		name, role.CreationID = role.PendingName, role.ReservationID
	}
	if !s.agentExists(name) {
		return "", ErrAssistantMissing
	}
	root, ok := s.agents.GetAgent(name)
	if !ok || root == nil || root.Status == types.AgentStatusDisabled || root.WorkspaceManager != nil {
		return "", ErrAssistantMissing
	}
	if marker := root.AssistantSetup; marker != nil {
		// Older hires cleared the reservation ID on settlement. Their immutable
		// marker still identifies the Base, role and exact reviewed team.
		if marker.ID != "" && (role.CreationID == "" || marker.ID == role.CreationID) &&
			marker.RunID == homeID && marker.OperationID == sharedRoleOperation(role.RoleID) && marker.ReviewDigest == team.Digest {
			return name, nil
		}
		return "", ErrAssistantMissing
	}
	// A song-first hire predates the unbound marker. Use only the original
	// created binding and its tracked copy, never an assigned namesake.
	for _, copy := range role.Copies {
		song, err := s.Song(copy.WorkspaceID)
		if err != nil || song.Home.ID != homeID || song.Provider.IsResource() || song.Provider.PluginID != team.PluginID ||
			song.Provider.BlueprintID != team.BlueprintID || song.Provider.ProjectTeamDigest != team.Digest ||
			song.Link.ID != workspace.AssistantProjectLinkID(homeID, song.Project.ID) || song.Link.Key.Normalize() != song.Home.GetAssistantProgramState().Key.Normalize() ||
			song.Home.OwnerUserID != song.Project.OwnerUserID {
			continue
		}
		instance := song.FilledRoles()[role.RoleID]
		if instance.RoleID != role.RoleID || instance.Name != name || instance.RoleSource != workspace.RoleSourceCreated {
			continue
		}
		local, found, err := s.workspaces.GetWorkspaceAgent(song.Project.ID, name)
		if err == nil && found && originalDefinition(root, local, instance) {
			return name, nil
		}
	}
	return "", ErrAssistantMissing
}

func originalDefinition(root, local *agent.Agent, instance workspace.AgentInstance) bool {
	return local != nil && root.Statistics != nil && local.Statistics != nil && !root.Statistics.CreatedAt.IsZero() &&
		root.Statistics.CreatedAt.Equal(local.Statistics.CreatedAt) && !root.Statistics.CreatedAt.After(instance.CreatedAt)
}
