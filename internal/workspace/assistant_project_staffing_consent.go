package workspace

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// Where a standing staffing consent came from.
const (
	// ProjectStaffingConsentFolderOffer is the folder card's Set up.
	ProjectStaffingConsentFolderOffer = "folder_offer"
	// ProjectStaffingConsentHomeSwitch is the switch on the Home's library panel.
	ProjectStaffingConsentHomeSwitch = "home_switch"
	// ProjectStaffingConsentReviewedCreate is a Create Workspace review that
	// listed the role's agent before the project was created.
	ProjectStaffingConsentReviewedCreate = "reviewed_create"
)

// ErrProjectStaffingConsentInvalid means a consent record (stored or requested)
// failed validation. A stored one that fails is treated as no consent.
var ErrProjectStaffingConsentInvalid = errors.New("project staffing consent is invalid")

// ProjectStaffingConsent is the user's one-time agreement that a project role of
// one blueprint is filled, on every project they open in this Home, by the one
// agent the consent created (hire once, assign many). It lives on the Home's
// AssistantProgramState so it travels in the Home envelope and is written under
// the same write fence as the library.
type ProjectStaffingConsent struct {
	GrantedAt time.Time `json:"granted_at"`
	Source    string    `json:"source"`
	OfferID   string    `json:"offer_id,omitempty"`
	// PluginID and BlueprintID name the project blueprint the consent covers;
	// TeamDigest is the fingerprint of its declared project roles
	// (projecttemplates.AssistantProjectDigest, the value pinned on every linked
	// project as AssistantProjectProviderOwner.ProjectTeamDigest).
	PluginID    string                       `json:"plugin_id"`
	BlueprintID string                       `json:"blueprint_id"`
	TeamDigest  string                       `json:"team_digest"`
	Roles       []ProjectStaffingConsentRole `json:"roles"`
	RevokedAt   *time.Time                   `json:"revoked_at,omitempty"`
}

// ProjectStaffingConsentRole is one project role the consent covers. AgentName
// is the agent the consent itself created; it is empty until the first create.
// PendingName is the name a create is about to use: it is reserved before the
// create and becomes AgentName only once that create is seen in a project, so
// a crash between the two can neither lose the agent nor adopt a stranger.
type ProjectStaffingConsentRole struct {
	RoleID      string `json:"role_id"`
	AgentName   string `json:"agent_name,omitempty"`
	PendingName string `json:"pending_name,omitempty"`
	// ReservedAt is when PendingName was reserved. A created binding older than
	// it cannot be the reserved create (an older per-song agent that happens to
	// carry the role's label), so it is never recorded. A record from before
	// this field keeps the name-only proof.
	ReservedAt *time.Time `json:"reserved_at,omitempty"`
	// ReservationID is a random ID set with PendingName. A create that binds the
	// agent into no project (the Home's hire, before any song exists) stamps it
	// on the agent it makes, so that agent can be recorded after a stop with no
	// project to prove it. It is cleared with PendingName.
	ReservationID string `json:"reservation_id,omitempty"`
	// CreationID retains the reservation witness after a successful hire.
	// A replacement definition with the same name cannot prove this marker.
	CreationID string `json:"creation_id,omitempty"`
	// Preserve original creation evidence independently of later approvals
	// and the continued existence of the first project.
	CreationTeamDigest string `json:"creation_team_digest,omitempty"`
	ProjectCreatedAt   string `json:"project_created_at,omitempty"`
	SkillsPending      bool   `json:"skills_pending,omitempty"`
	Provider           string `json:"provider,omitempty"`
	Model              string `json:"model,omitempty"`
	// Copies are the projects holding their own copy of AgentName, each with the
	// digest of that copy as Ori last wrote it. An edit to the agent is carried
	// to a copy only while the copy still has that digest: a copy the user
	// changed in its project keeps the change (D10).
	Copies []ProjectStaffingCopy `json:"copies,omitempty"`
}

// ProjectStaffingCopy is one project's own copy of a consent's agent.
type ProjectStaffingCopy struct {
	WorkspaceID string `json:"workspace_id"`
	Digest      string `json:"digest"`
}

// ProjectStaffingMaxCopies bounds the copies one role records. A project past
// it is simply not tracked, so an edit does not reach it.
const ProjectStaffingMaxCopies = 5000

// Clone returns a deep copy.
func (c *ProjectStaffingConsent) Clone() *ProjectStaffingConsent {
	if c == nil {
		return nil
	}
	clone := *c
	clone.Roles = append([]ProjectStaffingConsentRole(nil), c.Roles...)
	for i := range clone.Roles {
		clone.Roles[i].Copies = append([]ProjectStaffingCopy(nil), c.Roles[i].Copies...)
		if at := c.Roles[i].ReservedAt; at != nil {
			value := *at
			clone.Roles[i].ReservedAt = &value
		}
	}
	if c.RevokedAt != nil {
		value := *c.RevokedAt
		clone.RevokedAt = &value
	}
	return &clone
}

// Validate keeps a consent bounded and well formed.
func (c *ProjectStaffingConsent) Validate() error {
	invalid := func(what string) error { return fmt.Errorf("%w: %s", ErrProjectStaffingConsentInvalid, what) }
	if c == nil {
		return invalid("missing")
	}
	if c.GrantedAt.IsZero() {
		return invalid("granted_at")
	}
	switch c.Source {
	case ProjectStaffingConsentFolderOffer, ProjectStaffingConsentHomeSwitch, ProjectStaffingConsentReviewedCreate:
	default:
		return invalid("source")
	}
	if !consentText(c.OfferID, 160, true) || !consentText(c.PluginID, 160, false) || !consentText(c.BlueprintID, 160, false) {
		return invalid("identity")
	}
	if !lowerHex(c.TeamDigest, 64) {
		return invalid("team_digest")
	}
	if len(c.Roles) == 0 || len(c.Roles) > AssistantProgramMaxRoles {
		return invalid("roles")
	}
	seen := make(map[string]struct{}, len(c.Roles))
	for _, role := range c.Roles {
		if !consentText(role.RoleID, 80, false) || role.RoleID != strings.ToLower(role.RoleID) ||
			!consentText(role.AgentName, 80, true) || !consentText(role.PendingName, 80, true) ||
			!consentText(role.ReservationID, 80, true) || !consentText(role.CreationID, 80, true) ||
			!consentText(role.Provider, 120, true) || !consentText(role.Model, 240, true) {
			return invalid("role")
		}
		if role.CreationTeamDigest != "" && !lowerHex(role.CreationTeamDigest, 64) {
			return invalid("creation team")
		}
		if role.ProjectCreatedAt != "" {
			if _, err := time.Parse(time.RFC3339Nano, role.ProjectCreatedAt); err != nil || role.AgentName == "" {
				return invalid("project creation")
			}
		}
		if (role.ReservationID != "" && role.PendingName == "") || (role.SkillsPending && role.ReservationID == "") {
			return invalid("reservation")
		}
		if _, duplicate := seen[role.RoleID]; duplicate {
			return invalid("duplicate role")
		}
		seen[role.RoleID] = struct{}{}
		if len(role.Copies) > ProjectStaffingMaxCopies || (len(role.Copies) > 0 && role.AgentName == "") {
			return invalid("copies")
		}
		projects := make(map[string]struct{}, len(role.Copies))
		for _, entry := range role.Copies {
			if !consentText(entry.WorkspaceID, 160, false) || !lowerHex(entry.Digest, 64) {
				return invalid("copy")
			}
			if _, duplicate := projects[entry.WorkspaceID]; duplicate {
				return invalid("duplicate copy")
			}
			projects[entry.WorkspaceID] = struct{}{}
		}
	}
	if c.RevokedAt != nil && c.RevokedAt.Before(c.GrantedAt) {
		return invalid("revoked_at")
	}
	return nil
}

func consentText(value string, limit int, optional bool) bool {
	if value == "" {
		return optional
	}
	return len(value) <= limit && strings.TrimSpace(value) == value && !strings.ContainsAny(value, "\r\n\x00")
}

// reserves reports whether the consent holds roleID's pending name agentName.
func (c *ProjectStaffingConsent) reserves(roleID, agentName string) bool {
	role, found := c.Role(roleID)
	return found && agentName != "" && role.AgentName == "" && role.PendingName == agentName
}

// records reports whether the consent recorded agentName for roleID.
func (c *ProjectStaffingConsent) records(roleID, agentName string) bool {
	role, found := c.Role(roleID)
	return found && agentName != "" && role.AgentName == agentName
}

// Active is true for a valid consent that has not been switched off.
func (c *ProjectStaffingConsent) Active() bool {
	return c != nil && c.RevokedAt == nil && c.Validate() == nil
}

// Covers reports whether the consent is for this exact project blueprint.
func (c *ProjectStaffingConsent) Covers(pluginID, blueprintID string) bool {
	return c != nil && c.PluginID == pluginID && c.BlueprintID == blueprintID
}

// Role returns the consent's entry for one project role.
func (c *ProjectStaffingConsent) Role(roleID string) (ProjectStaffingConsentRole, bool) {
	if c == nil {
		return ProjectStaffingConsentRole{}, false
	}
	for _, role := range c.Roles {
		if role.RoleID == roleID {
			return role, true
		}
	}
	return ProjectStaffingConsentRole{}, false
}

// How a project role is filled under the standing consent.
const (
	ProjectStaffingSkip   = "skip"
	ProjectStaffingCreate = "create"
	ProjectStaffingBind   = "bind"
	ProjectStaffingStop   = "stop"
)

// Why a role is skipped or stopped.
const (
	ProjectStaffingNoConsent        = "no_consent"
	ProjectStaffingConsentRevoked   = "consent_revoked"
	ProjectStaffingNotCovered       = "not_covered"
	ProjectStaffingConsentStale     = "consent_stale"
	ProjectStaffingAssistantMissing = "assistant_missing"
)

// ProjectStaffingFacts are what the decision reads besides the consent itself.
type ProjectStaffingFacts struct {
	PluginID    string
	BlueprintID string
	// TeamDigest is the installed blueprint's project-team digest, as pinned on
	// the project being staffed.
	TeamDigest string
	RoleID     string
	// RoleLabel is the role's declared label: the shared agent's name ("Studio
	// Assistant"), never "<label> · <project>".
	RoleLabel string
	// AgentExists says whether an agent of that name is in the user's agents.
	AgentExists func(name string) bool
	// NameTaken says whether a create may not use the name: an existing agent,
	// or an agent already in the Home or the project.
	NameTaken func(name string) bool
}

// ProjectStaffingDecision is how one project role is filled.
type ProjectStaffingDecision struct {
	Action    string
	Reason    string
	AgentName string
}

// DecideProjectStaffing is the one rule for filling a project role under the
// Home's standing consent:
//
//	no consent, or switched off   → skip (the manual path stays available)
//	another blueprint or role     → skip
//	team digest differs           → stop: consent_stale
//	no agent recorded yet         → create, with the first free name
//	recorded agent exists         → bind that agent
//	recorded agent is gone        → stop: assistant_missing
//
// It never binds an agent the consent did not record: a name taken by anything
// else makes the create use the next free name instead (D3).
func DecideProjectStaffing(consent *ProjectStaffingConsent, facts ProjectStaffingFacts) ProjectStaffingDecision {
	switch {
	case consent == nil || consent.Validate() != nil:
		return ProjectStaffingDecision{Action: ProjectStaffingSkip, Reason: ProjectStaffingNoConsent}
	case consent.RevokedAt != nil:
		return ProjectStaffingDecision{Action: ProjectStaffingSkip, Reason: ProjectStaffingConsentRevoked}
	case !consent.Covers(facts.PluginID, facts.BlueprintID):
		return ProjectStaffingDecision{Action: ProjectStaffingSkip, Reason: ProjectStaffingNotCovered}
	case consent.TeamDigest != facts.TeamDigest:
		return ProjectStaffingDecision{Action: ProjectStaffingStop, Reason: ProjectStaffingConsentStale}
	}
	role, covered := consent.Role(facts.RoleID)
	if !covered {
		return ProjectStaffingDecision{Action: ProjectStaffingSkip, Reason: ProjectStaffingNotCovered}
	}
	if role.AgentName == "" {
		name := FirstFreeAgentName(facts.RoleLabel, facts.NameTaken)
		if name == "" {
			return ProjectStaffingDecision{Action: ProjectStaffingStop, Reason: ProjectStaffingAssistantMissing}
		}
		return ProjectStaffingDecision{Action: ProjectStaffingCreate, AgentName: name}
	}
	if facts.AgentExists != nil && facts.AgentExists(role.AgentName) {
		return ProjectStaffingDecision{Action: ProjectStaffingBind, AgentName: role.AgentName}
	}
	return ProjectStaffingDecision{Action: ProjectStaffingStop, Reason: ProjectStaffingAssistantMissing, AgentName: role.AgentName}
}

// maxAgentNameSuffix bounds the search for a free name.
const maxAgentNameSuffix = 99

// FirstFreeAgentName is label, or "label 2", "label 3", … : the first name taken
// does not claim. It returns "" when the label is empty or no name is free.
func FirstFreeAgentName(label string, taken func(name string) bool) string {
	label = strings.TrimSpace(label)
	if label == "" {
		return ""
	}
	for n := 1; n <= maxAgentNameSuffix; n++ {
		name := label
		if n > 1 {
			suffix := " " + strconv.Itoa(n)
			if runes := []rune(label); len(runes)+len(suffix) > 80 {
				name = string(runes[:80-len(suffix)])
			}
			name += suffix
		} else if runes := []rune(label); len(runes) > 80 {
			name = string(runes[:80])
		}
		if taken == nil || !taken(name) {
			return name
		}
	}
	return ""
}

// maxProjectStaffingConsents bounds a Base's agreements: one per song team it
// allows, and a Base allows at most 8 attachments.
const maxProjectStaffingConsents = 8

// StaffingConsentFor returns the Base's agreement for one song team (its
// project blueprint), or nil. A Base holds one per team (plain-song-team).
func (state *AssistantProgramState) StaffingConsentFor(pluginID, blueprintID string) *ProjectStaffingConsent {
	for _, consent := range state.staffingConsents() {
		if consent.Covers(pluginID, blueprintID) {
			return consent.Clone()
		}
	}
	return nil
}

// GetProjectStaffingConsent returns the Base's first agreement, or nil: for a
// Base with one song team, its only one. A reader with a song or a team uses
// StaffingConsentFor (plain-song-team).
func (state *AssistantProgramState) GetProjectStaffingConsent() *ProjectStaffingConsent {
	if state == nil {
		return nil
	}
	return state.ProjectStaffingConsent.Clone()
}

// StaffingConsents returns copies of every agreement the Base holds, its first
// first.
func (state *AssistantProgramState) StaffingConsents() []*ProjectStaffingConsent {
	stored := state.staffingConsents()
	consents := make([]*ProjectStaffingConsent, 0, len(stored))
	for _, consent := range stored {
		consents = append(consents, consent.Clone())
	}
	return consents
}

func (state *AssistantProgramState) staffingConsents() []*ProjectStaffingConsent {
	if state == nil {
		return nil
	}
	var consents []*ProjectStaffingConsent
	if state.ProjectStaffingConsent != nil {
		consents = append(consents, state.ProjectStaffingConsent)
	}
	for _, consent := range state.MoreProjectStaffingConsents {
		if consent != nil {
			consents = append(consents, consent)
		}
	}
	return consents
}

// putStaffingConsent stores an agreement in its team's place: the place that
// already covers that team, else the first place while it is empty (or holds an
// unreadable record), else a new place among the others. Only a Base's second
// agreement writes the others, so a Base with one keeps its old shape.
func (state *AssistantProgramState) putStaffingConsent(next *ProjectStaffingConsent) error {
	first := state.ProjectStaffingConsent
	if first == nil || first.Validate() != nil || first.Covers(next.PluginID, next.BlueprintID) {
		state.ProjectStaffingConsent = next.Clone()
		return nil
	}
	for index, consent := range state.MoreProjectStaffingConsents {
		if consent.Covers(next.PluginID, next.BlueprintID) {
			state.MoreProjectStaffingConsents[index] = next.Clone()
			return nil
		}
	}
	if 1+len(state.MoreProjectStaffingConsents) >= maxProjectStaffingConsents {
		return fmt.Errorf("%w: too many agreements", ErrProjectStaffingConsentInvalid)
	}
	state.MoreProjectStaffingConsents = append(state.MoreProjectStaffingConsents, next.Clone())
	return nil
}

// StaffingTeamKey names one song team in MoreProjectStaffingOffersDismissed.
func StaffingTeamKey(pluginID, blueprintID string) string {
	return strings.TrimSpace(pluginID) + "/" + strings.TrimSpace(blueprintID)
}

// StaffingOfferDismissed reports whether the owner said "Not now" to adding
// one team's shared assistant. baseTeam says the team is the Base-level team,
// whose answer is the one a Base kept before it had two teams.
func (state *AssistantProgramState) StaffingOfferDismissed(pluginID, blueprintID string, baseTeam bool) bool {
	if state == nil {
		return false
	}
	if baseTeam {
		return state.ProjectStaffingOfferDismissedAt != nil
	}
	_, dismissed := state.MoreProjectStaffingOffersDismissed[StaffingTeamKey(pluginID, blueprintID)]
	return dismissed
}

// DismissStaffingOffer records one team's "Not now". It reports false when it
// was already recorded.
func (state *AssistantProgramState) DismissStaffingOffer(pluginID, blueprintID string, baseTeam bool, at time.Time) bool {
	if state == nil || state.StaffingOfferDismissed(pluginID, blueprintID, baseTeam) {
		return false
	}
	if baseTeam {
		value := at.UTC()
		state.ProjectStaffingOfferDismissedAt = &value
		return true
	}
	if state.MoreProjectStaffingOffersDismissed == nil {
		state.MoreProjectStaffingOffersDismissed = map[string]time.Time{}
	}
	state.MoreProjectStaffingOffersDismissed[StaffingTeamKey(pluginID, blueprintID)] = at.UTC()
	return true
}

// ProjectStaffingConsentGrant is a fresh consent to record.
type ProjectStaffingConsentGrant struct {
	Source      string
	OfferID     string
	PluginID    string
	BlueprintID string
	TeamDigest  string
	RoleIDs     []string
	// InitiallyOff records a hire without consenting to project staffing.
	// It must never replace an existing decision, even momentarily.
	InitiallyOff bool
}

// ProjectStaffingConsents reads and writes a Home's standing staffing consent.
// Every write is one Update of the Home, so it goes through the workspace write
// fence like every other Home write.
type ProjectStaffingConsents struct {
	store Store
	now   func() time.Time
}

// NewProjectStaffingConsents binds the consent service to a workspace store.
func NewProjectStaffingConsents(store Store) *ProjectStaffingConsents {
	return &ProjectStaffingConsents{store: store, now: time.Now}
}

// ReadFor returns the Home's consent for one song team (nil when there is
// none). A stored record that fails validation is reported as
// ErrProjectStaffingConsentInvalid.
func (c *ProjectStaffingConsents) ReadFor(homeID, pluginID, blueprintID string) (*ProjectStaffingConsent, error) {
	home, err := c.home(homeID)
	if err != nil {
		return nil, err
	}
	consent := home.GetAssistantProgramState().StaffingConsentFor(pluginID, blueprintID)
	if consent != nil && consent.Validate() != nil {
		return nil, ErrProjectStaffingConsentInvalid
	}
	return consent, nil
}

// Read returns the Home's first consent (nil when there is none): for a Base
// with one song team, its only one. A reader with a song or a team uses
// ReadFor (plain-song-team).
func (c *ProjectStaffingConsents) Read(homeID string) (*ProjectStaffingConsent, error) {
	home, err := c.home(homeID)
	if err != nil {
		return nil, err
	}
	consent := home.GetAssistantProgramState().GetProjectStaffingConsent()
	if consent != nil && consent.Validate() != nil {
		return nil, ErrProjectStaffingConsentInvalid
	}
	return consent, nil
}

// ReadAll returns every valid consent the Home holds, its first first. An
// unreadable one is left out, as no consent.
func (c *ProjectStaffingConsents) ReadAll(homeID string) ([]*ProjectStaffingConsent, error) {
	home, err := c.home(homeID)
	if err != nil {
		return nil, err
	}
	stored := home.GetAssistantProgramState().StaffingConsents()
	consents := make([]*ProjectStaffingConsent, 0, len(stored))
	for _, consent := range stored {
		if consent.Validate() == nil {
			consents = append(consents, consent)
		}
	}
	return consents, nil
}

func (c *ProjectStaffingConsents) home(homeID string) (*Workspace, error) {
	if c == nil || c.store == nil || strings.TrimSpace(homeID) == "" {
		return nil, ErrAssistantStationNotFound
	}
	home, err := c.store.Get(strings.TrimSpace(homeID))
	if err != nil || home == nil || home.GetAssistantProgramState() == nil || home.GetAssistantProjectLink() != nil {
		return nil, ErrAssistantStationNotFound
	}
	return home, nil
}

// updateFor applies fn to the Home's current consent for one song team in one
// fenced Home write. fn returns the consent to store and whether anything
// changed; what it stores must stay that team's.
func (c *ProjectStaffingConsents) updateFor(homeID, pluginID, blueprintID string, fn func(current *ProjectStaffingConsent) (*ProjectStaffingConsent, bool, error)) (*ProjectStaffingConsent, error) {
	return c.updateWhere(homeID, func(consent *ProjectStaffingConsent) bool { return consent.Covers(pluginID, blueprintID) },
		func(current *ProjectStaffingConsent) (*ProjectStaffingConsent, bool, error) {
			next, changed, err := fn(current)
			if err == nil && changed && !next.Covers(pluginID, blueprintID) {
				return nil, false, ErrProjectStaffingConsentInvalid
			}
			return next, changed, err
		})
}

// updateWhere applies fn, in one fenced Home write, to the first consent the
// Home holds that find matches (nil when none does).
func (c *ProjectStaffingConsents) updateWhere(homeID string, find func(*ProjectStaffingConsent) bool, fn func(current *ProjectStaffingConsent) (*ProjectStaffingConsent, bool, error)) (*ProjectStaffingConsent, error) {
	if _, err := c.home(homeID); err != nil {
		return nil, err
	}
	var result *ProjectStaffingConsent
	err := c.store.Update(strings.TrimSpace(homeID), func(home *Workspace) error {
		state := home.GetAssistantProgramState()
		if state == nil || home.GetAssistantProjectLink() != nil {
			return ErrAssistantStationNotFound
		}
		var current *ProjectStaffingConsent
		for _, consent := range state.StaffingConsents() {
			if find(consent) {
				current = consent
				break
			}
		}
		if current != nil && current.Validate() != nil {
			current = nil // An unreadable record is replaced, never extended.
		}
		next, changed, err := fn(current)
		if err != nil {
			return err
		}
		result = next.Clone()
		if !changed {
			return errConsentUnchanged
		}
		if err := next.Validate(); err != nil {
			return err
		}
		if err := state.putStaffingConsent(next); err != nil {
			return err
		}
		home.SetAssistantProgramState(state)
		return nil
	})
	if errors.Is(err, errConsentUnchanged) {
		return result, nil
	}
	if err != nil {
		return nil, err
	}
	return result, nil
}

var errConsentUnchanged = errors.New("project staffing consent unchanged")

// Grant records a fresh consent for one project blueprint. An active consent for
// the same blueprint and team digest is kept as it is (granting twice is one
// grant). A consent replaced for the same blueprint keeps the agents it already
// created for roles still declared, so the Home never gets a second shared
// assistant for a role it already has one for.
//
// Each song team has its own consent (plain-song-team): a grant for one team
// leaves another team's consent as it is.
func (c *ProjectStaffingConsents) Grant(homeID string, grant ProjectStaffingConsentGrant) (*ProjectStaffingConsent, error) {
	return c.updateFor(homeID, grant.PluginID, grant.BlueprintID, func(current *ProjectStaffingConsent) (*ProjectStaffingConsent, bool, error) {
		if grant.InitiallyOff && current != nil {
			return current, false, ErrProjectStaffingConsentInvalid
		}
		if current.Active() && current.Covers(grant.PluginID, grant.BlueprintID) && current.TeamDigest == grant.TeamDigest {
			return current, false, nil
		}
		next := &ProjectStaffingConsent{
			GrantedAt: c.now().UTC(), Source: grant.Source, OfferID: grant.OfferID,
			PluginID: grant.PluginID, BlueprintID: grant.BlueprintID, TeamDigest: grant.TeamDigest,
		}
		if grant.InitiallyOff {
			off := next.GrantedAt
			next.RevokedAt = &off
		}
		for _, roleID := range grant.RoleIDs {
			role := ProjectStaffingConsentRole{RoleID: roleID}
			if current.Covers(grant.PluginID, grant.BlueprintID) {
				if earlier, found := current.Role(roleID); found {
					role = earlier
					if current.TeamDigest != grant.TeamDigest && earlier.AgentName != "" && earlier.CreationTeamDigest == "" {
						role.CreationTeamDigest = current.TeamDigest
					}
				}
			}
			next.Roles = append(next.Roles, role)
		}
		if err := next.Validate(); err != nil {
			return nil, false, err
		}
		return next, true, nil
	})
}

// newReservationID is a random ID for one reservation.
func newReservationID() (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]), nil
}

// ReserveAgent records the name a create is about to use for a role, before the
// create runs. It writes only while the role has no agent yet; a later
// reservation replaces an earlier one that never became an agent. Every
// reservation carries a random ReservationID: reserving the same name again
// keeps it, and a reservation from before the ID existed gains one.
func (c *ProjectStaffingConsents) ReserveAgent(homeID, pluginID, blueprintID, teamDigest, roleID, agentName string) error {
	if !consentText(agentName, 80, false) {
		return ErrProjectStaffingConsentInvalid
	}
	reservationID, err := newReservationID()
	if err != nil {
		return err
	}
	_, err = c.updateFor(homeID, pluginID, blueprintID, func(current *ProjectStaffingConsent) (*ProjectStaffingConsent, bool, error) {
		if current == nil || !current.Covers(pluginID, blueprintID) || current.TeamDigest != teamDigest {
			return current, false, ErrProjectStaffingConsentInvalid
		}
		next := current.Clone()
		for i := range next.Roles {
			if next.Roles[i].RoleID != roleID {
				continue
			}
			if next.Roles[i].AgentName != "" {
				return current, false, ErrProjectStaffingConsentInvalid
			}
			if next.Roles[i].PendingName == agentName && next.Roles[i].ReservedAt != nil {
				if next.Roles[i].ReservationID != "" {
					return current, false, nil
				}
				next.Roles[i].ReservationID = reservationID
				return next, true, nil
			}
			now := c.now().UTC()
			next.Roles[i].PendingName, next.Roles[i].ReservedAt = agentName, &now
			next.Roles[i].ReservationID = reservationID
			next.Roles[i].SkillsPending = false
			return next, true, nil
		}
		return current, false, ErrProjectStaffingConsentInvalid
	})
	return err
}

// RequireSkillCompletion prevents a marker-only recovery after a stop
// between creating the profile and persisting its declared skills.
func (c *ProjectStaffingConsents) RequireSkillCompletion(homeID, pluginID, blueprintID, teamDigest, roleID, reservationID string) error {
	_, err := c.updateFor(homeID, pluginID, blueprintID, func(current *ProjectStaffingConsent) (*ProjectStaffingConsent, bool, error) {
		if current != nil && current.TeamDigest == teamDigest && reservationID != "" {
			next := current.Clone()
			for i := range next.Roles {
				role := &next.Roles[i]
				if role.RoleID == roleID && role.ReservationID == reservationID {
					role.SkillsPending = true
					return next, true, nil
				}
			}
		}
		return current, false, ErrProjectStaffingConsentInvalid
	})
	return err
}

// RecordAgent saves the agent the consent's create made for a role, so every
// later project binds that same agent. Only the reserved name can be recorded,
// and only while the role has no agent: a recorded name is never replaced. The
// caller has seen that exact name created in a project for this role.
func (c *ProjectStaffingConsents) RecordAgent(homeID, pluginID, blueprintID, teamDigest, roleID, agentName string) error {
	return c.RecordCreatedAgent(homeID, pluginID, blueprintID, teamDigest, roleID, agentName, time.Time{})
}

func (c *ProjectStaffingConsents) RecordCreatedAgent(homeID, pluginID, blueprintID, teamDigest, roleID, agentName string, projectCreatedAt time.Time) error {
	_, err := c.updateFor(homeID, pluginID, blueprintID, func(current *ProjectStaffingConsent) (*ProjectStaffingConsent, bool, error) {
		if current == nil || !current.Covers(pluginID, blueprintID) || current.TeamDigest != teamDigest {
			return current, false, nil
		}
		next := current.Clone()
		for i := range next.Roles {
			role := &next.Roles[i]
			if role.RoleID == roleID && role.AgentName == "" && role.PendingName != "" && role.PendingName == agentName {
				role.CreationID = role.ReservationID
				role.SkillsPending = false
				if !projectCreatedAt.IsZero() {
					role.ProjectCreatedAt = projectCreatedAt.UTC().Format(time.RFC3339Nano)
				}
				role.AgentName, role.PendingName, role.ReservedAt, role.ReservationID = agentName, "", nil, ""
				return next, true, nil
			}
		}
		return current, false, nil
	})
	return err
}

// ReleaseReservation drops a role's pending name when a create under it was
// seen to fail because someone else's agent already has that name, so the next
// create picks the next free name. It writes only while the role has no agent
// and agentName is still the pending name.
func (c *ProjectStaffingConsents) ReleaseReservation(homeID, roleID, agentName string) error {
	_, err := c.updateWhere(homeID, func(consent *ProjectStaffingConsent) bool { return consent.reserves(roleID, agentName) },
		func(current *ProjectStaffingConsent) (*ProjectStaffingConsent, bool, error) {
			if current == nil || agentName == "" {
				return current, false, nil
			}
			next := current.Clone()
			for i := range next.Roles {
				role := &next.Roles[i]
				if role.RoleID == roleID && role.AgentName == "" && role.PendingName == agentName {
					role.PendingName, role.ReservedAt, role.ReservationID = "", nil, ""
					role.SkillsPending = false
					return next, true, nil
				}
			}
			return current, false, nil
		})
	return err
}

// ForgetAgent clears a role's recorded agent when that exact agent is gone (the
// caller checked), so the next project opened creates a fresh one and records
// it. A different recorded name is never touched.
func (c *ProjectStaffingConsents) ForgetAgent(homeID, pluginID, blueprintID, roleID, agentName string) (*ProjectStaffingConsent, error) {
	return c.updateFor(homeID, pluginID, blueprintID, func(current *ProjectStaffingConsent) (*ProjectStaffingConsent, bool, error) {
		if current == nil || !current.Covers(pluginID, blueprintID) {
			return current, false, ErrProjectStaffingConsentInvalid
		}
		next := current.Clone()
		for i := range next.Roles {
			role := &next.Roles[i]
			if role.RoleID != roleID {
				continue
			}
			if role.AgentName != agentName || agentName == "" {
				return current, false, ErrProjectStaffingConsentInvalid
			}
			role.CreationID, role.ProjectCreatedAt, role.CreationTeamDigest = "", "", ""
			role.AgentName, role.PendingName, role.ReservedAt, role.ReservationID, role.Copies = "", "", nil, "", nil
			return next, true, nil
		}
		return current, false, ErrProjectStaffingConsentInvalid
	})
}

// TrackCopy records a project's own copy of a role's recorded agent, with the
// digest of that copy as Ori wrote it. A project already tracked keeps its
// record: a later read of the copy could be the user's own edit. Nothing is
// written when agentName is not the role's agent, or the limit is reached.
func (c *ProjectStaffingConsents) TrackCopy(homeID, roleID, agentName, workspaceID, digest string) error {
	_, err := c.updateWhere(homeID, func(consent *ProjectStaffingConsent) bool { return consent.records(roleID, agentName) },
		func(current *ProjectStaffingConsent) (*ProjectStaffingConsent, bool, error) {
			if current == nil || agentName == "" {
				return current, false, nil
			}
			next := current.Clone()
			for i := range next.Roles {
				role := &next.Roles[i]
				if role.RoleID != roleID || role.AgentName != agentName || len(role.Copies) >= ProjectStaffingMaxCopies {
					continue
				}
				for _, entry := range role.Copies {
					if entry.WorkspaceID == workspaceID {
						return current, false, nil
					}
				}
				role.Copies = append(role.Copies, ProjectStaffingCopy{WorkspaceID: workspaceID, Digest: digest})
				return next, true, nil
			}
			return current, false, nil
		})
	return err
}

// SetCopyDigests records what carrying an edit did to a role's copies: each
// tracked project in digests now has that digest, and each in drop is no
// longer tracked (it no longer has the agent). Projects not tracked are never
// added here, and nothing is written when agentName is no longer the role's.
func (c *ProjectStaffingConsents) SetCopyDigests(homeID, roleID, agentName string, digests map[string]string, drop []string) error {
	_, err := c.updateWhere(homeID, func(consent *ProjectStaffingConsent) bool { return consent.records(roleID, agentName) },
		func(current *ProjectStaffingConsent) (*ProjectStaffingConsent, bool, error) {
			if current == nil || agentName == "" {
				return current, false, nil
			}
			dropped := make(map[string]bool, len(drop))
			for _, id := range drop {
				dropped[id] = true
			}
			next := current.Clone()
			changed := false
			for i := range next.Roles {
				role := &next.Roles[i]
				if role.RoleID != roleID || role.AgentName != agentName {
					continue
				}
				kept := role.Copies[:0]
				for _, entry := range role.Copies {
					if dropped[entry.WorkspaceID] {
						changed = true
						continue
					}
					if digest, found := digests[entry.WorkspaceID]; found && digest != entry.Digest {
						entry.Digest, changed = digest, true
					}
					kept = append(kept, entry)
				}
				role.Copies = kept
			}
			return next, changed, nil
		})
	return err
}

// Revoke switches the Home's first consent off: for a Base with one song team,
// its only one. A switch with a team uses RevokeFor.
func (c *ProjectStaffingConsents) Revoke(homeID string) (*ProjectStaffingConsent, error) {
	first, err := c.Read(homeID)
	if err != nil || first == nil {
		return first, err
	}
	return c.RevokeFor(homeID, first.PluginID, first.BlueprintID)
}

// RevokeFor switches one song team's consent off (D7): each team's assistant
// has its own switch (plain-song-team). Songs of that team opened afterwards
// get no agent; the record and its agent stay, so switching it back on reuses
// the same agent.
func (c *ProjectStaffingConsents) RevokeFor(homeID, pluginID, blueprintID string) (*ProjectStaffingConsent, error) {
	return c.updateFor(homeID, pluginID, blueprintID, func(current *ProjectStaffingConsent) (*ProjectStaffingConsent, bool, error) {
		if current == nil || current.RevokedAt != nil {
			return current, false, nil
		}
		next := current.Clone()
		now := c.now().UTC()
		if now.Before(next.GrantedAt) {
			now = next.GrantedAt
		}
		next.RevokedAt = &now
		return next, true, nil
	})
}
