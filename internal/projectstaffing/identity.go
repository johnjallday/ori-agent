package projectstaffing

import (
	"context"
	"time"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/store"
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
	if err != nil || consent == nil || consent.Validate() != nil || !consent.Covers(team.PluginID, team.BlueprintID) {
		return "", ErrNoConsent
	}
	role, ok := consent.Role(team.Roles[0].ID)
	if !ok || len(consent.Roles) != 1 || consent.TeamDigest != team.Digest {
		return "", ErrConsentStale
	}
	if role.SkillsPending {
		return "", ErrReservationHeld
	}
	creationTeam := role.CreationTeamDigest
	if creationTeam == "" {
		creationTeam = team.Digest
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
			marker.RunID == homeID && marker.OperationID == sharedRoleOperation(role.RoleID) && marker.ReviewDigest == creationTeam && role.ProjectCreatedAt == "" {
			return name, nil
		}
		return "", ErrAssistantMissing
	}
	if role.ProjectCreatedAt != "" {
		if root.Statistics != nil && !root.Statistics.CreatedAt.IsZero() && root.Statistics.CreatedAt.UTC().Format(time.RFC3339Nano) == role.ProjectCreatedAt {
			return name, nil
		}
		return "", ErrAssistantMissing
	}
	// A song-first hire predates the unbound marker. Use only the original
	// created binding and its tracked copy, never an assigned namesake.
	for _, copy := range role.Copies {
		song, err := s.Song(copy.WorkspaceID)
		if err != nil || song.Home.ID != homeID || song.Provider.IsResource() || song.Provider.PluginID != team.PluginID ||
			song.Provider.BlueprintID != team.BlueprintID || song.Provider.ProjectTeamDigest != creationTeam ||
			song.Link.ID != workspace.AssistantProjectLinkID(homeID, song.Project.ID) || song.Link.Key.Normalize() != song.Home.GetAssistantProgramState().Key.Normalize() ||
			song.Home.OwnerUserID != song.Project.OwnerUserID || !workspace.AssistantProjectLinkMirrorsAgree(s.workspaces, song.Project) {
			continue
		}
		instance := song.FilledRoles()[role.RoleID]
		if instance.RoleID != role.RoleID || instance.Name != name || instance.RoleSource != workspace.RoleSourceCreated {
			continue
		}
		local, found, err := s.workspaces.GetWorkspaceAgent(song.Project.ID, name)
		if err == nil && found && originalDefinition(root, local, instance, copy.Digest) {
			return name, nil
		}
	}
	return "", ErrAssistantMissing
}

// PendingSkillHire identifies an interrupted creation, not a usable agent.
func (s *Service) PendingSkillHire(homeID string, team Team, entry workspace.ProjectStaffingConsentRole) bool {
	if !entry.SkillsPending || entry.AgentName != "" || len(team.Roles) != 1 || len(team.Roles[0].Skills) == 0 ||
		team.Roles[0].ID != entry.RoleID || !s.holdsMarker(entry.PendingName, homeID, entry.RoleID, entry.ReservationID) {
		return false
	}
	root, ok := s.agents.GetAgent(entry.PendingName)
	return ok && root != nil && root.AssistantSetup != nil && root.AssistantSetup.ReviewDigest == team.Digest && root.Status != types.AgentStatusDisabled
}

func sharedBlueprintRole(pluginID, blueprintID string) string {
	app, ok := folderdigest.SharedAssistantForReader(pluginID)
	if ok && app.Project.BlueprintID == blueprintID {
		return app.Project.RoleID
	}
	return ""
}

// Take the witness BEFORE checking the creation evidence. A replacement
// between either read and the bind then fails the adapter's source fence.
func (s *Service) bindWitness(name string) string {
	return s.bindProfile(name).Witness
}

func (s *Service) bindProfile(name string) store.StaffingProfile {
	profiles, ok := s.agents.(store.Store)
	if !ok {
		return store.StaffingProfile{}
	}
	for _, profile := range store.ReadStaffingSnapshot(context.Background(), profiles).Profiles {
		if profile.Name == name && !profile.Paused {
			return profile
		}
	}
	return store.StaffingProfile{}
}

func sharedProjectRole(p workspace.AssistantProjectProviderOwner) string {
	app, ok := folderdigest.SharedAssistantForReader(p.PluginID)
	if !ok || p.IsResource() || p.BlueprintID != app.Project.BlueprintID || p.BlueprintVersion != app.Project.Version || p.ProjectTeamID != app.Project.TeamID {
		return ""
	}
	return app.Project.RoleID
}

// A reviewed split project must not rebind a replacement of a shared
// profile by name. A disabled, vanished or disputed hire is not an autofill
// vacancy. In particular, a Studio hire did not authorize staffing a song.
func (s *Service) checkSongHire(homeID string, p workspace.AssistantProjectProviderOwner, roles []workspace.AssistantProgramRoleSpec, consent *workspace.ProjectStaffingConsent) error {
	roleID := sharedProjectRole(p)
	if roleID == "" || consent == nil {
		return nil
	}
	if !consent.Active() {
		return ErrNoConsent
	}
	entry, ok := consent.Role(roleID)
	if !ok || len(roles) != 1 || roles[0].ID != entry.RoleID || consent.TeamDigest != p.ProjectTeamDigest {
		return ErrConsentStale
	}
	if entry.AgentName == "" {
		if entry.PendingName != "" && s.agentExists(entry.PendingName) {
			return ErrReservationHeld
		}
		return nil
	}
	_, err := s.VerifiedHire(homeID, Team{PluginID: p.PluginID, BlueprintID: p.BlueprintID, Digest: p.ProjectTeamDigest, Roles: roles})
	return err
}

func originalDefinition(root, local *agent.Agent, instance workspace.AgentInstance, trackedDigest string) bool {
	if local == nil || root.Statistics == nil || root.Statistics.CreatedAt.IsZero() || root.Statistics.CreatedAt.After(instance.CreatedAt) {
		return false
	}
	if local.Statistics != nil {
		return root.Statistics.CreatedAt.Equal(local.Statistics.CreatedAt)
	}
	// The guarded production adapter intentionally saves only a definition.
	// Require the digest recorded at settlement (or last verified carry),
	// never a comparison to a possibly customized song prompt alone.
	return trackedDigest != "" && CopyDigest(root) == trackedDigest
}

// SharedSource witnesses an existing, enabled hire only. A later assignment
// must supply the same witness to the role adapter, even for a namesake.
func (s *Service) SharedSource(homeID string, team Team, name string) (witness, definition string) {
	profile := s.bindProfile(name)
	if profile.Witness == "" || profile.DefinitionDigest == "" {
		return "", ""
	}
	hired, err := s.HomeAssistant(homeID, team.PluginID, team.BlueprintID)
	if err != nil || hired != name {
		return "", ""
	}
	return profile.Witness, profile.DefinitionDigest
}
