// Package projectstaffing fills a linked project's roles with the one shared
// agent the Home's standing consent names: hire once, assign many.
//
// It decides and records; it never staffs. The caller performs the actual
// staffing through the existing reviewed seams (the setup journey's
// review_project_staffing → add_project_staffing, or the staffing adapter's
// StaffRoleOnWorkspace), so every check those seams make still applies.
package projectstaffing

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Agents is the slice of the user's agent store this package reads.
type Agents interface {
	ListAgents() []string
	GetAgent(name string) (*agent.Agent, bool)
}

var (
	// ErrNotShared means the project's roles are not covered by a shared
	// assistant: the program has no split project provider, or the Home's
	// consent is for another blueprint. The caller keeps its own behaviour.
	ErrNotShared = errors.New("projectstaffing: this project's roles are not shared")
	// ErrNoConsent means the Home has no standing consent, or it is switched off.
	ErrNoConsent = errors.New("projectstaffing: no standing consent")
	// ErrConsentStale means the installed blueprint's team changed since the
	// user agreed: they are asked again once, on the Home.
	ErrConsentStale = errors.New("projectstaffing: the consent is for an older team")
	// ErrAssistantMissing means the agent the consent created is gone.
	ErrAssistantMissing = errors.New("projectstaffing: the shared assistant is missing")
	// ErrReservationHeld means an agent holds the name a create reserved, but no
	// project proves the consent created it: the owner decides, nothing is made.
	ErrReservationHeld = errors.New("projectstaffing: an unrecorded agent holds the reserved name")
)

// Modes a fill uses, as the staffing input spells them.
const (
	ModeCreate = "create"
	ModeBind   = "bind"
)

// Fill is how one project role is filled.
type Fill struct {
	SourceWitness string `json:"-"`
	RoleID        string
	Label         string
	Name          string
	Mode          string
}

// Grant asks Fill to record a fresh consent when the Home has none (or it is
// switched off): the folder card's Set up is that consent.
type Grant struct {
	Source  string
	OfferID string
}

// Service decides and records shared staffing for linked projects.
type Service struct {
	// ResumeSkills is wired at startup for owner-confirmed retries only.
	ResumeSkills func(context.Context, workspace.AssistantProgramRoleSpec, string, *agent.AssistantSetupProvenance) error
	workspaces   workspace.Store
	agents       Agents
	consents     *workspace.ProjectStaffingConsents
	// homes holds one *sync.Mutex per Home: see WithHome.
	homes sync.Map
}

// New binds the service to the workspace and agent stores.
func New(workspaces workspace.Store, agents Agents) *Service {
	return &Service{workspaces: workspaces, agents: agents, consents: workspace.NewProjectStaffingConsents(workspaces)}
}

// Consents exposes the Home consent store the service writes through.
func (s *Service) Consents() *workspace.ProjectStaffingConsents {
	if s == nil {
		return nil
	}
	return s.consents
}

// Song is a linked project with a split project provider, and its Home.
type Song struct {
	Project  *workspace.Workspace
	Home     *workspace.Workspace
	Link     *workspace.AssistantProjectLink
	Provider workspace.AssistantProjectProviderOwner
}

// Song resolves a linked project. A project without a split provider (no team
// digest to scope a consent to) is ErrNotShared.
func (s *Service) Song(projectID string) (Song, error) {
	if s == nil || s.workspaces == nil {
		return Song{}, ErrNotShared
	}
	project, err := s.workspaces.Get(strings.TrimSpace(projectID))
	if err != nil || project == nil {
		return Song{}, ErrNotShared
	}
	link := project.GetAssistantProjectLink()
	if link == nil || link.ProjectProvider == nil || !link.ProjectProvider.Valid() || workspace.SeparateCatalogAssignment(link) {
		return Song{}, ErrNotShared
	}
	home, err := s.workspaces.Get(link.StationWorkspaceID)
	if err != nil || home == nil || home.GetAssistantProgramState() == nil || home.GetAssistantProjectLink() != nil {
		return Song{}, ErrNotShared
	}
	return Song{Project: project, Home: home, Link: link, Provider: *link.ProjectProvider}, nil
}

// RequiredRoles are the project roles the song's blueprint requires.
func (song Song) RequiredRoles() []workspace.AssistantProgramRoleSpec {
	if song.Link == nil {
		return nil
	}
	var roles []workspace.AssistantProgramRoleSpec
	for _, role := range song.Link.ProjectRoles {
		if role.Required && role.Scope == workspace.AssistantRoleScopeProject {
			roles = append(roles, role)
		}
	}
	return roles
}

// FilledRoles are the project roles already bound in the song, by role ID.
func (song Song) FilledRoles() map[string]workspace.AgentInstance {
	filled := map[string]workspace.AgentInstance{}
	if song.Link == nil || song.Project == nil {
		return filled
	}
	instances := map[string]workspace.AgentInstance{}
	for _, instance := range song.Project.GetAgentInstances() {
		instances[instance.ID] = instance
	}
	for _, binding := range song.Link.ProjectBindings.Bindings {
		if instance, found := instances[binding.AgentInstanceID]; found && instance.Name == binding.AgentName {
			filled[binding.RoleID] = instance
		}
	}
	return filled
}

// Fill says how each of roleIDs (required, unfilled project roles of the song)
// is filled under the Home's consent. With grant set, a Home with no consent, or
// one switched off, first gets a fresh consent. A create reserves the name it
// will use before returning, so Settle can recognise it afterwards.
func (s *Service) fill(projectID string, roleIDs []string, grant *Grant) ([]Fill, error) {
	song, err := s.Song(projectID)
	if err != nil {
		return nil, err
	}
	consent, err := s.consents.ReadFor(song.Home.ID, song.Provider.PluginID, song.Provider.BlueprintID)
	if err != nil {
		consent = nil // An unreadable record is no consent; a grant replaces it.
	}
	if grant != nil && (consent == nil || consent.RevokedAt != nil) {
		consent, err = s.consents.Grant(song.Home.ID, s.grantFor(song, *grant))
		if err != nil {
			return nil, err
		}
	}
	return s.decide(song, consent, roleIDs, true)
}

// Plan says how each of roleIDs would be filled under the Home's consent as it
// stands, exactly as Fill decides, but writes nothing: no grant, no reservation.
// A create's Name is the name a Fill now would reserve; a later Fill may pick
// another if one is taken in between. Errors are Fill's.
func (s *Service) Plan(projectID string, roleIDs []string) ([]Fill, error) {
	song, err := s.Song(projectID)
	if err != nil {
		return nil, err
	}
	consent, err := s.consents.ReadFor(song.Home.ID, song.Provider.PluginID, song.Provider.BlueprintID)
	if err != nil {
		consent = nil
	}
	return s.decide(song, consent, roleIDs, false)
}

// decide is the per-role decision Fill and Plan share; reserve records a
// create's name before returning.
func (s *Service) decide(song Song, consent *workspace.ProjectStaffingConsent, roleIDs []string, reserve bool) ([]Fill, error) {
	team := Team{
		PluginID: song.Provider.PluginID, BlueprintID: song.Provider.BlueprintID, Digest: song.Provider.ProjectTeamDigest,
		Roles: song.RequiredRoles(),
	}
	var witness string
	roleID := sharedProjectRole(song.Provider)
	if reserve && roleID != "" && consent != nil {
		if entry, ok := consent.Role(roleID); ok && entry.AgentName != "" {
			witness = s.bindWitness(entry.AgentName)
			if witness == "" {
				return nil, ErrAssistantMissing
			}
		}
	}
	if err := s.checkSongHire(song.Home.ID, song.Provider, team.Roles, consent); err != nil {
		return nil, err
	}
	fills, err := s.decideTeam(song.Home.ID, team, consent, roleIDs, s.nameTaken(song), reserve)
	for i := range fills {
		if reserve && fills[i].RoleID == roleID && fills[i].Mode == ModeBind {
			if witness == "" {
				return nil, ErrAssistantMissing
			}
			fills[i].SourceWitness = witness
		}
	}
	return fills, err
}

// decideTeam is decide for a team that need not belong to a project yet: the
// same rule table, whether a song is being staffed or the Home hires its
// shared assistant before any song exists. taken is the create's collision
// rule for where the decision is made.
func (s *Service) decideTeam(homeID string, team Team, consent *workspace.ProjectStaffingConsent, roleIDs []string,
	taken func(string) bool, reserve bool) ([]Fill, error) {
	return s.decideTeamNamed(homeID, team, consent, roleIDs, taken, reserve, nil)
}

func (s *Service) decideTeamNamed(homeID string, team Team, consent *workspace.ProjectStaffingConsent, roleIDs []string,
	taken func(string) bool, reserve bool, names map[string]string) ([]Fill, error) {
	roles := map[string]workspace.AssistantProgramRoleSpec{}
	for _, role := range team.Roles {
		roles[role.ID] = role
	}
	fills := make([]Fill, 0, len(roleIDs))
	for _, roleID := range roleIDs {
		role, declared := roles[roleID]
		if !declared {
			return nil, ErrNotShared
		}
		decision := workspace.DecideProjectStaffing(consent, workspace.ProjectStaffingFacts{
			PluginID: team.PluginID, BlueprintID: team.BlueprintID, TeamDigest: team.Digest,
			RoleID: role.ID, RoleLabel: role.Label, AgentExists: s.agentExists, NameTaken: taken,
		})
		switch decision.Action {
		case workspace.ProjectStaffingCreate:
			if name := names[role.ID]; name != "" {
				// An explicitly confirmed name is exact: never suffix it, adopt
				// its holder, or replace a different in-flight reservation.
				entry, _ := consent.Role(role.ID)
				if taken(name) || (entry.PendingName != "" && entry.PendingName != name) {
					return nil, ErrReservationHeld
				}
				decision.AgentName = name
			}
			// An agent already holds the name an earlier create reserved and no
			// project proves the consent made it: never step around it with a
			// second create (that is how a second shared agent was born).
			if entry, found := consent.Role(role.ID); found && entry.PendingName != "" &&
				entry.PendingName != decision.AgentName && s.agentExists(entry.PendingName) {
				return nil, ErrReservationHeld
			}
			if reserve {
				if err := s.consents.ReserveAgent(homeID, team.PluginID, team.BlueprintID,
					team.Digest, role.ID, decision.AgentName); err != nil {
					return nil, err
				}
			}
			fills = append(fills, Fill{RoleID: role.ID, Label: role.Label, Name: decision.AgentName, Mode: ModeCreate})
		case workspace.ProjectStaffingBind:
			fills = append(fills, Fill{RoleID: role.ID, Label: role.Label, Name: decision.AgentName, Mode: ModeBind})
		case workspace.ProjectStaffingStop:
			if decision.Reason == workspace.ProjectStaffingConsentStale {
				return nil, ErrConsentStale
			}
			return nil, ErrAssistantMissing
		default:
			if decision.Reason == workspace.ProjectStaffingNotCovered {
				return nil, ErrNotShared
			}
			return nil, ErrNoConsent
		}
	}
	return fills, nil
}

func (s *Service) grantFor(song Song, grant Grant) workspace.ProjectStaffingConsentGrant {
	request := workspace.ProjectStaffingConsentGrant{
		Source: grant.Source, OfferID: grant.OfferID, PluginID: song.Provider.PluginID,
		BlueprintID: song.Provider.BlueprintID, TeamDigest: song.Provider.ProjectTeamDigest,
	}
	for _, role := range song.RequiredRoles() {
		request.RoleIDs = append(request.RoleIDs, role.ID)
	}
	return request
}

// Settle records, from the song's own staffing, the agent the consent's create
// made: a role bound to an agent this song created, whose name is the one the
// consent reserved. Nothing else is ever recorded (D3). It then records the
// song's copy of the consent's agent, so a later edit can reach it (D10). It is
// safe to repeat.
func (s *Service) settle(projectID string) error {
	song, err := s.Song(projectID)
	if err != nil {
		return nil
	}
	consent, err := s.consents.ReadFor(song.Home.ID, song.Provider.PluginID, song.Provider.BlueprintID)
	if err != nil || consent == nil || !consent.Covers(song.Provider.PluginID, song.Provider.BlueprintID) ||
		consent.TeamDigest != song.Provider.ProjectTeamDigest {
		return nil
	}
	filled := song.FilledRoles()
	for _, role := range consent.Roles {
		if role.AgentName != "" || role.PendingName == "" {
			continue
		}
		instance, found := filled[role.RoleID]
		if !found || instance.RoleSource != workspace.RoleSourceCreated || instance.Name != role.PendingName {
			continue
		}
		// A binding created before the reservation is some earlier agent that
		// carries the same name, never the reserved create.
		if role.ReservedAt != nil && instance.CreatedAt.Before(*role.ReservedAt) {
			continue
		}
		var createdAt time.Time
		if sharedProjectRole(song.Provider) == role.RoleID {
			root, ok := s.agents.GetAgent(instance.Name)
			local, found, err := s.workspaces.GetWorkspaceAgent(projectID, instance.Name)
			if !ok || root == nil || root.AssistantSetup != nil || err != nil || !found || local == nil || role.SkillsPending ||
				!originalDefinition(root, local, instance, CopyDigest(local)) || (role.ReservedAt != nil && root.Statistics.CreatedAt.Before(*role.ReservedAt)) {
				return ErrAssistantMissing
			}
			createdAt = root.Statistics.CreatedAt
		}
		if err := s.consents.RecordCreatedAgent(song.Home.ID, song.Provider.PluginID, song.Provider.BlueprintID,
			song.Provider.ProjectTeamDigest, role.RoleID, instance.Name, createdAt); err != nil {
			return err
		}
	}
	return s.trackCopies(song)
}

// Recover finishes a shared create that was bound in some project of the Home
// but never recorded (a stop between the bind and Settle): every project linked
// to homeID is settled, which records a pending name only from a created
// binding of that exact name, the same proof Settle always requires. It does
// nothing while no role of the consent has a pending name. A hire the Home made
// with no project is finished first, by its own proof (see settleShared).
func (s *Service) recoverHome(homeID string) error {
	if s == nil || s.workspaces == nil {
		return nil
	}
	if err := s.settleShared(homeID); err != nil {
		return err
	}
	pending := false
	for _, role := range s.consentRoles(homeID) {
		if role.AgentName == "" && role.PendingName != "" {
			pending = true
		}
	}
	if !pending {
		return nil
	}
	projects, err := s.linkedProjects(homeID)
	if err != nil {
		return err
	}
	for _, project := range projects {
		if err := s.settle(project.ID); err != nil {
			return err
		}
	}
	return nil
}

// linkedProjects are the projects whose link names homeID as their Home.
func (s *Service) linkedProjects(homeID string) ([]*workspace.Workspace, error) {
	ids, err := s.workspaces.List()
	if err != nil {
		return nil, err
	}
	var projects []*workspace.Workspace
	for _, id := range ids {
		project, getErr := s.workspaces.Get(id)
		if getErr != nil || project == nil {
			continue
		}
		if link := project.GetAssistantProjectLink(); link != nil && link.StationWorkspaceID == homeID {
			projects = append(projects, project)
		}
	}
	return projects, nil
}

// UnrecordedHolder is the pending name of one of the consent's roles when an
// agent of that name exists but no project proves the consent created it (a
// stop after the create and before the bind, or someone else's agent). Such a
// name is never adopted and never stepped around with a second create: the
// owner decides. It is "" when there is none.
func (s *Service) unrecordedHolder(homeID string, roleIDs []string) string {
	if s == nil {
		return ""
	}
	roles := s.consentRoles(homeID)
	for _, roleID := range roleIDs {
		for _, role := range roles {
			if role.RoleID == roleID && role.AgentName == "" && role.PendingName != "" && s.agentExists(role.PendingName) {
				return role.PendingName
			}
		}
	}
	return ""
}

// AgentExists says whether the user has an agent of that name.
func (s *Service) AgentExists(name string) bool { return s != nil && s.agentExists(name) }

// agentOrigins is the agent store's own answer to where a name comes from.
type agentOrigins interface {
	AgentOrigin(name string) (store.AgentOrigin, bool)
}

// agentExists is true only for an agent in the user's own roster. A song keeps
// its own copy of the agents it had, and the store lists such a workspace-only
// copy by name; that copy is not the shared assistant and is never bound (D3).
func (s *Service) agentExists(name string) bool {
	if s.agents == nil {
		return false
	}
	if _, found := s.agents.GetAgent(name); !found {
		return false
	}
	if origins, ok := s.agents.(agentOrigins); ok {
		origin, found := origins.AgentOrigin(name)
		return found && origin.Source != store.SourceWorkspace
	}
	return true
}

// nameTaken is the create's own collision rule: any agent the user has, or any
// agent already in the Home, the project or another project of the same Home
// (a per-song agent whose roster entry is gone still names an agent there, and
// a shared create must never be confused with it later).
func (s *Service) nameTaken(song Song) func(string) bool {
	targets := []*workspace.Workspace{song.Home, song.Project}
	if song.Home != nil && s.workspaces != nil {
		if siblings, err := s.linkedProjects(song.Home.ID); err == nil {
			targets = append(targets, siblings...)
		}
	}
	return func(name string) bool {
		if s.agents != nil {
			for _, existing := range s.agents.ListAgents() {
				if strings.EqualFold(strings.TrimSpace(existing), name) {
					return true
				}
			}
		}
		for _, target := range targets {
			for _, instance := range target.GetAgentInstances() {
				if strings.EqualFold(strings.TrimSpace(instance.Name), name) {
					return true
				}
			}
		}
		return false
	}
}
