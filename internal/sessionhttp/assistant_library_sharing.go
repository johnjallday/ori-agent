package sessionhttp

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projectstaffing"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The Home's switch for its shared assistant (D7) and the two ways back when
// the consent cannot apply: a plugin update changed the team (stale, asked once
// on the Home, never per song) or the assistant it created is gone. Each change
// is the owner's, on this Home only; none is an agent tool.

// Where the Home's consent for its shared assistant stands.
const (
	sharingUnavailable = "unavailable" // no installed blueprint opens this Home's songs
	sharingNone        = "none"        // never agreed (e.g. a Home built before this)
	sharingOn          = "on"
	sharingOff         = "off"
	sharingStale       = "stale" // agreed for an older team; review the updated one
)

type librarySharingView struct {
	State     string `json:"state"`
	RoleLabel string `json:"role_label,omitempty"`
	// AgentName is the assistant the consent created; empty until the first open.
	AgentName        string `json:"agent_name,omitempty"`
	AssistantMissing bool   `json:"assistant_missing,omitempty"`
	// Hired says the Home has its shared assistant: the consent records it and
	// the agent exists, whether or not the switch adds it to songs right now
	// (assistant-reads-projects FR13, FR15). The Home lists it; it is not
	// chatted with there.
	Hired bool `json:"hired,omitempty"`
	// OfferDismissed says the owner answered "Not now" to the Home's one offer
	// to add its shared assistant (FR16).
	OfferDismissed bool `json:"offer_dismissed,omitempty"`
	// TeamDigest is what turning sharing on (or reviewing it) agrees to: the
	// installed blueprint's team. The browser sends it back unchanged; it also
	// names the team when the Base has more than one (plain-song-team).
	TeamDigest string `json:"team_digest,omitempty"`
	// ReadsNothing says the team is the Base's own (the plain song team): its
	// assistant never reads the songs' project files, whatever song details
	// say, and cannot see inside them (plain-song-team R4, R19).
	ReadsNothing bool `json:"reads_nothing,omitempty"`
}

// projectTeamFor is the Base-level team: the one song team another package
// provides, or the Base's own when it is the only one (plain-song-team).
func (h *Handler) projectTeamFor(scope projectlibrary.Scope, home *workspace.Workspace) (projectlibrary.ProjectTeam, bool) {
	if h.projectTeamOverride != nil {
		return h.projectTeamOverride(scope, home)
	}
	return h.installedProjectTeam(scope, home)
}

// sharingTeam is one song team whose shared assistant the Base may have.
// Additional is a team beside the Base-level one, such as the plain song team
// beside an app plugin's: it keeps its own "Not now" (plain-song-team).
type sharingTeam struct {
	team       projectlibrary.ProjectTeam
	additional bool
}

func (t sharingTeam) staffing() projectstaffing.Team {
	return projectstaffing.Team{PluginID: t.team.PluginID, BlueprintID: t.team.BlueprintID, Digest: t.team.Digest,
		Roles: t.team.Roles, Additional: t.additional}
}

// sharingTeams are the Base's song teams, the Base-level one first: each has
// its own shared assistant and its own switch (plain-song-team R16, R17).
func (h *Handler) sharingTeams(scope projectlibrary.Scope, home *workspace.Workspace) []sharingTeam {
	base, baseOK := h.projectTeamFor(scope, home)
	var teams []sharingTeam
	if baseOK && len(base.Roles) > 0 {
		teams = append(teams, sharingTeam{team: base})
	}
	if h.projectTeamOverride != nil || h.installedPluginLister == nil || home == nil {
		return teams
	}
	state := home.GetAssistantProgramState()
	owner := state.HomeProvider
	if owner == nil && state.GroupTemplate != nil {
		owner = state.GroupTemplate.ProgramHomeOwner
	}
	installed, err := h.installedPluginLister.List()
	if err != nil || owner == nil {
		return teams
	}
	for _, team := range projectlibrary.CompatibleProjectTeams(installed, owner, scope) {
		if baseOK && team.PluginID == base.PluginID && team.BlueprintID == base.BlueprintID {
			continue
		}
		teams = append(teams, sharingTeam{team: team, additional: true})
	}
	return teams
}

// sharingTeamFor is the team a request names by its team digest, or the
// Base-level team when it names none. A digest no team has now is answered
// with the Base-level team, whose own digest check then says it changed.
func (h *Handler) sharingTeamFor(scope projectlibrary.Scope, home *workspace.Workspace, teamDigest string) (sharingTeam, bool) {
	teams := h.sharingTeams(scope, home)
	if teamDigest != "" {
		for _, team := range teams {
			if team.team.Digest == teamDigest {
				return team, true
			}
		}
	}
	for _, team := range teams {
		if !team.additional {
			return team, true
		}
	}
	return sharingTeam{}, false
}

// songSharingTeam is the team a song was put on the map with.
func (h *Handler) songSharingTeam(scope projectlibrary.Scope, home *workspace.Workspace, pluginID, blueprintID string) (sharingTeam, bool) {
	for _, team := range h.sharingTeams(scope, home) {
		if team.team.PluginID == pluginID && team.team.BlueprintID == blueprintID {
			return team, true
		}
	}
	return sharingTeam{}, false
}

// entrySharingTeam is the team a catalog song would be put on the map with,
// from its eligibility (the qualified blueprint picked by its file type).
func (h *Handler) entrySharingTeam(ctx context.Context, scope projectlibrary.Scope, home *workspace.Workspace, entryID string) (sharingTeam, bool) {
	opener := h.libraryOpener()
	if opener == nil || entryID == "" {
		return sharingTeam{}, false
	}
	eligible, err := opener.Eligibility(ctx, scope, entryID)
	if err != nil {
		return sharingTeam{}, false
	}
	return h.blueprintSharingTeam(scope, home, eligible.BlueprintID)
}

// blueprintSharingTeam is the team of a qualified blueprint ID
// ("plugin:<plugin>:<blueprint>"), as eligibility names a song's team.
func (h *Handler) blueprintSharingTeam(scope projectlibrary.Scope, home *workspace.Workspace, qualifiedID string) (sharingTeam, bool) {
	if qualifiedID == "" {
		return sharingTeam{}, false
	}
	for _, team := range h.sharingTeams(scope, home) {
		if "plugin:"+team.team.PluginID+":"+team.team.BlueprintID == qualifiedID {
			return team, true
		}
	}
	return sharingTeam{}, false
}

func (h *Handler) agentExists(name string) bool {
	return strings.TrimSpace(name) != "" && h.projectStaffing.AgentExists(name)
}

// librarySharing reads the Home's consent against the Base-level team.
func (h *Handler) librarySharing(scope projectlibrary.Scope, home *workspace.Workspace) librarySharingView {
	team, ok := h.sharingTeamFor(scope, home, "")
	if !ok {
		return librarySharingView{State: sharingUnavailable}
	}
	return h.librarySharingFor(home, team)
}

// librarySharingMore are the views of the Base's other teams' assistants, each
// with its own switch (plain-song-team R17). Empty for a Base with one team.
func (h *Handler) librarySharingMore(scope projectlibrary.Scope, home *workspace.Workspace) []librarySharingView {
	var views []librarySharingView
	for _, team := range h.sharingTeams(scope, home) {
		if team.additional {
			views = append(views, h.librarySharingFor(home, team))
		}
	}
	return views
}

// librarySharingFor reads the Home's consent for one team.
func (h *Handler) librarySharingFor(home *workspace.Workspace, shared sharingTeam) librarySharingView {
	team := shared.team
	if len(team.Roles) == 0 || home == nil {
		return librarySharingView{State: sharingUnavailable}
	}
	labels := make([]string, 0, len(team.Roles))
	for _, role := range team.Roles {
		labels = append(labels, role.Label)
	}
	view := librarySharingView{State: sharingNone, RoleLabel: strings.Join(labels, ", "), TeamDigest: team.Digest}
	state := home.GetAssistantProgramState()
	if owner := state.HomeProvider; owner != nil && strings.EqualFold(owner.PluginID, team.PluginID) {
		view.ReadsNothing = true
	}
	view.OfferDismissed = state.StaffingOfferDismissed(team.PluginID, team.BlueprintID, !shared.additional)
	consent := state.StaffingConsentFor(team.PluginID, team.BlueprintID)
	if consent == nil || consent.Validate() != nil || !consent.Covers(team.PluginID, team.BlueprintID) {
		return view
	}
	switch {
	case consent.RevokedAt != nil:
		view.State = sharingOff
	case consent.TeamDigest != team.Digest:
		view.State = sharingStale
	default:
		view.State = sharingOn
	}
	for _, role := range team.Roles {
		if entry, covered := consent.Role(role.ID); covered && entry.AgentName != "" {
			view.AgentName = entry.AgentName
			view.AssistantMissing = !h.agentExists(entry.AgentName)
			// The older, pre-split Home has no independent provider or shared
			// seat. Preserve its own sharing display and recovery controls.
			if state.HomeProvider != nil && h.projectStaffing != nil {
				_, err := h.projectStaffing.HomeAssistant(home.ID, team.PluginID, team.BlueprintID)
				view.AssistantMissing = err != nil
			}
			view.Hired = !view.AssistantMissing
		}
	}
	return view
}

// The group Map needs only the label and whether it can link to the existing
// offer. Consent and the team digest stay on the library page that owns them.
type sharedAssistantOffer struct {
	Label   string `json:"label"`
	CanHire bool   `json:"can_hire"`
}

// sharedAssistantOffer is the Base's first open offer to add a team's shared
// assistant, the Base-level team's first ("Add your Song Assistant" once the app's
// is answered; plain-song-team R17).
func (h *Handler) sharedAssistantOffer(scope projectlibrary.Scope, home *workspace.Workspace) *sharedAssistantOffer {
	for _, team := range h.sharingTeams(scope, home) {
		sharing := h.librarySharingFor(home, team)
		if sharing.State != sharingNone || sharing.Hired || sharing.OfferDismissed {
			continue
		}
		return &sharedAssistantOffer{Label: sharing.RoleLabel, CanHire: h.assistantLibraryProviderEvidence(scope, home)}
	}
	return nil
}

type librarySharingRequest struct {
	RequestID  string `json:"request_id"`
	Enabled    bool   `json:"enabled"`
	TeamDigest string `json:"team_digest,omitempty"`
	// Hire, with Enabled, also hires the shared assistant now instead of at the
	// first song opened: the Home's offer to a Home set up before Homes hired
	// it at setup (FR16).
	Hire bool `json:"hire,omitempty"`
	// FirstApproval is the song setup review: enable only if this Home still
	// has no consent. It never re-enables an old grant or hires on the Home.
	FirstApproval bool `json:"first_approval,omitempty"`
}

// SetAssistantLibrarySharing handles
// POST /api/workspaces/{workspaceID}/assistant-program/library/sharing:
// switch the Home's shared assistant off, or on (a fresh consent, also how a
// stale one is renewed after its review). Turning it on agrees to the exact team
// the switch showed: a team_digest that no longer matches is a 409 with the
// fresh state, never a silent consent to something else.
func (h *Handler) SetAssistantLibrarySharing(w http.ResponseWriter, r *http.Request) {
	scope, home, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request librarySharingRequest
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if strings.TrimSpace(request.RequestID) == "" || len(request.RequestID) > 120 || len(request.TeamDigest) > 64 || (request.FirstApproval && (!request.Enabled || request.Hire)) {
		_ = orihttp.RespondBadRequest(w, "Invalid library request")
		return
	}
	if h.projectStaffing == nil {
		_ = orihttp.RespondConflict(w, "Sharing the assistant is unavailable")
		return
	}
	// Each team's assistant has its own switch; the request names its team by
	// the digest the switch showed, and no digest is the Base-level team's.
	shared, found := h.sharingTeamFor(scope, home, request.TeamDigest)
	current := librarySharingView{State: sharingUnavailable}
	if found {
		current = h.librarySharingFor(home, shared)
	}
	if current.State == sharingUnavailable {
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
			"error": "No installed blueprint opens this Base's projects, so there is no assistant to share.", "reason": sharingUnavailable,
		})
		return
	}
	consents := h.projectStaffing.Consents()
	if request.Enabled && request.Hire {
		h.hireLibrarySharedAssistant(w, r, scope, home, shared, current, request)
		return
	}
	unlock := h.lockHomeStaffing(home.ID)
	defer unlock()
	if request.FirstApproval {
		// Recheck the owner, provider and Home setting under the same lock as
		// other sharing decisions. Never fall back to the settings switch.
		var freshOK bool
		scope, home, freshOK = h.assistantLibraryScope(w, r)
		if !freshOK {
			return
		}
		plan := h.homeStaffingPlanFor(scope, home, shared)
		if !plan.CanReviewSharing || plan.Sharing.TeamDigest != request.TeamDigest {
			_ = orihttp.RespondConflict(w, "Assistant sharing changed. Review the current choice again.")
			return
		}
		current = plan.Sharing
	}
	if !request.Enabled {
		if current.State == sharingOn || current.State == sharingStale {
			if _, err := consents.RevokeFor(home.ID, shared.team.PluginID, shared.team.BlueprintID); err != nil {
				respondSharingError(w, err)
				return
			}
		}
	} else {
		if request.TeamDigest != current.TeamDigest {
			_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
				"error": "The assistant changed while you were looking. Review it again.", "reason": "sharing_changed",
				"sharing": current,
			})
			return
		}
		fresh, ok := h.sharingTeamFor(scope, home, request.TeamDigest)
		if !ok {
			respondSharingError(w, errors.New("team unavailable"))
			return
		}
		team := fresh.team
		// Grant exactly the team the person saw, read again inside the turn.
		if team.Digest != request.TeamDigest {
			_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
				"error": "The assistant changed while you were looking. Review it again.", "reason": "sharing_changed",
				"sharing": h.librarySharingFor(home, fresh),
			})
			return
		}
		grant := workspace.ProjectStaffingConsentGrant{
			Source: workspace.ProjectStaffingConsentHomeSwitch, PluginID: team.PluginID,
			BlueprintID: team.BlueprintID, TeamDigest: team.Digest,
		}
		for _, role := range team.Roles {
			grant.RoleIDs = append(grant.RoleIDs, role.ID)
		}
		if _, err := consents.Grant(home.ID, grant); err != nil {
			respondSharingError(w, err)
			return
		}
	}
	h.respondSharing(w, scope, home.ID)
}

// ErrBaseAssistantChanged means the team the owner was shown is not the team
// installed now, so nothing was approved or hired.
var ErrBaseAssistantChanged = errors.New("the Base's assistant changed while the owner was looking")

// ErrBaseAssistantUnavailable means the Base has no shared assistant to hire:
// no installed blueprint opens its songs, or hiring is not wired.
var ErrBaseAssistantUnavailable = errors.New("the Base has no shared assistant to hire")

// hireSharedAssistant is the owner's yes to the Home's offer to hire its shared
// assistant. In one turn under the Home's lock it records the Home's approval
// for exactly the team the owner saw (source home_switch) and hires the shared
// assistant, so the Home lists it before any song is opened. names, when set,
// are the names the owner was shown by role id (nil lets the hire choose).
// Nothing is granted unless the owner asked. The Base's own switch and Set up
// Base's press both come here.
func (h *Handler) hireSharedAssistant(ctx context.Context, scope projectlibrary.Scope, home *workspace.Workspace,
	current librarySharingView, teamDigest, requestID string, names map[string]string) error {
	if teamDigest != current.TeamDigest {
		return ErrBaseAssistantChanged
	}
	fresh, ok := h.sharingTeamFor(scope, home, teamDigest)
	team := fresh.team
	if !ok || team.Digest != teamDigest {
		return ErrBaseAssistantChanged
	}
	if h.sharedAgentCreator == nil || h.projectStaffing == nil {
		return ErrBaseAssistantUnavailable
	}
	shared := fresh.staffing()
	grant := workspace.ProjectStaffingConsentGrant{
		Source: workspace.ProjectStaffingConsentHomeSwitch, PluginID: team.PluginID,
		BlueprintID: team.BlueprintID, TeamDigest: team.Digest,
	}
	for _, role := range team.Roles {
		grant.RoleIDs = append(grant.RoleIDs, role.ID)
	}
	modelReady := h.staffingModelReady != nil && h.staffingModelReady()
	return h.projectStaffing.WithHome(home.ID, func(tx *projectstaffing.Tx) error {
		if _, err := tx.Consents().Grant(home.ID, grant); err != nil {
			return err
		}
		_, err := tx.HireSharedNamed(ctx, shared,
			projectstaffing.Grant{Source: workspace.ProjectStaffingConsentHomeSwitch, OfferID: requestID},
			modelReady, names, h.sharedAgentCreator)
		return err
	})
}

// HireBaseAssistant is the Base's offer to hire its shared assistant (its own
// "Add your <role>") for a caller in process: Set up Base's press. It is the
// same approval for exactly the team shown and the same guarded hire as the
// switch's; name is the agent name the owner was shown ("" lets the hire
// choose). A Base that has its assistant already is left as it is, so a
// repeated press hires once. It returns the assistant the Base has afterwards.
func (h *Handler) HireBaseAssistant(ctx context.Context, ownerUserID, homeID, teamDigest, name, requestID string) (string, error) {
	scope, err := h.portfolioLibraryScope(ownerUserID, homeID)
	if err != nil {
		return "", err
	}
	home, err := h.workspaceTaskStore.Get(scope.HomeID)
	if err != nil || home == nil || h.projectStaffing == nil {
		return "", ErrPortfolioSetupUnavailable
	}
	// The team the owner was shown, by its digest: Set up Base hires each
	// team's assistant on its own line (plain-song-team R17).
	shared, found := h.sharingTeamFor(scope, home, teamDigest)
	if !found {
		return "", ErrBaseAssistantUnavailable
	}
	current := h.librarySharingFor(home, shared)
	switch {
	case current.State == sharingUnavailable:
		return "", ErrBaseAssistantUnavailable
	case current.Hired:
		return current.AgentName, nil
	}
	var names map[string]string
	if name = strings.TrimSpace(name); name != "" {
		if len(shared.team.Roles) != 1 {
			return "", ErrBaseAssistantChanged
		}
		names = map[string]string{shared.team.Roles[0].ID: name}
	}
	if err := h.hireSharedAssistant(ctx, scope, home, current, teamDigest, requestID, names); err != nil {
		return "", err
	}
	return h.librarySharingFor(h.reloadHome(home), shared).AgentName, nil
}

// hireLibrarySharedAssistant is the switch turned on with hire: the owner's yes
// to the Home's offer, through hireSharedAssistant.
func (h *Handler) hireLibrarySharedAssistant(w http.ResponseWriter, r *http.Request, scope projectlibrary.Scope,
	home *workspace.Workspace, shared sharingTeam, current librarySharingView, request librarySharingRequest) {
	err := h.hireSharedAssistant(r.Context(), scope, home, current, request.TeamDigest, request.RequestID, nil)
	switch {
	case err == nil:
	case errors.Is(err, ErrBaseAssistantChanged):
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
			"error": "The assistant changed while you were looking. Review it again.", "reason": "sharing_changed",
			"sharing": h.librarySharingFor(home, shared),
		})
		return
	case errors.Is(err, ErrBaseAssistantUnavailable):
		_ = orihttp.RespondConflict(w, "Hiring the assistant is unavailable")
		return
	case errors.Is(err, projectstaffing.ErrNoModel):
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
			"error": "Choose a model for new agents first, then add the assistant.", "reason": staffingNeedsModel,
			"sharing": h.librarySharingFor(h.reloadHome(home), shared),
		})
		return
	case errors.Is(err, projectstaffing.ErrReservationHeld):
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
			"error": "An agent with the assistant's name already exists, and Ori did not make it for this Base.", "reason": staffingReconcile,
			"sharing": h.librarySharingFor(h.reloadHome(home), shared),
		})
		return
	default:
		respondSharingError(w, err)
		return
	}
	h.respondSharing(w, scope, home.ID)
}

// reloadHome is the Home as stored now, or the copy given when it cannot be read.
func (h *Handler) reloadHome(home *workspace.Workspace) *workspace.Workspace {
	if fresh, err := h.workspaceTaskStore.Get(home.ID); err == nil && fresh != nil {
		return fresh
	}
	return home
}

// DismissAssistantLibrarySharingOffer handles
// POST /api/workspaces/{workspaceID}/assistant-program/library/sharing/offer:
// the owner's "Not now" to the Home's offer to add its shared assistant. It is
// remembered on the Home; nothing is granted or hired, and the switch stays.
func (h *Handler) DismissAssistantLibrarySharingOffer(w http.ResponseWriter, r *http.Request) {
	scope, home, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request struct {
		RequestID string `json:"request_id"`
		// TeamDigest names the team whose offer this is; none is the
		// Base-level team's (plain-song-team: each team keeps its own answer).
		TeamDigest string `json:"team_digest,omitempty"`
	}
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if strings.TrimSpace(request.RequestID) == "" || len(request.RequestID) > 120 || len(request.TeamDigest) > 64 {
		_ = orihttp.RespondBadRequest(w, "Invalid library request")
		return
	}
	shared, found := h.sharingTeamFor(scope, home, request.TeamDigest)
	if !found || (request.TeamDigest != "" && shared.team.Digest != request.TeamDigest) {
		_ = orihttp.RespondConflict(w, "The assistant changed while you were looking. Review it again.")
		return
	}
	err := h.workspaceTaskStore.Update(home.ID, func(current *workspace.Workspace) error {
		state := current.GetAssistantProgramState()
		if state == nil || current.GetAssistantProjectLink() != nil {
			return workspace.ErrAssistantStationNotFound
		}
		if !state.DismissStaffingOffer(shared.team.PluginID, shared.team.BlueprintID, !shared.additional, time.Now()) {
			return errSharingOfferUnchanged
		}
		current.SetAssistantProgramState(state)
		return nil
	})
	if err != nil && !errors.Is(err, errSharingOfferUnchanged) {
		respondSharingError(w, err)
		return
	}
	h.respondSharing(w, scope, home.ID)
}

var errSharingOfferUnchanged = errors.New("sharing offer already dismissed")

// ReAddAssistantLibrarySharing handles
// POST /api/workspaces/{workspaceID}/assistant-program/library/sharing/assistant:
// the shared assistant the consent created is gone, so the next song opened
// gets a fresh one (created then, its name recorded). Songs already open keep
// what they have.
func (h *Handler) ReAddAssistantLibrarySharing(w http.ResponseWriter, r *http.Request) {
	scope, home, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request struct {
		RequestID string `json:"request_id"`
		// TeamDigest names the team whose assistant is gone; none is the
		// Base-level team's.
		TeamDigest string `json:"team_digest,omitempty"`
	}
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if strings.TrimSpace(request.RequestID) == "" || len(request.RequestID) > 120 || len(request.TeamDigest) > 64 {
		_ = orihttp.RespondBadRequest(w, "Invalid library request")
		return
	}
	if h.projectStaffing == nil {
		_ = orihttp.RespondConflict(w, "Sharing the assistant is unavailable")
		return
	}
	shared, found := h.sharingTeamFor(scope, home, request.TeamDigest)
	if !found {
		respondSharingError(w, errors.New("team unavailable"))
		return
	}
	current := h.librarySharingFor(home, shared)
	if !current.AssistantMissing {
		// Nothing to replace (it exists, or none was made yet): an answer, not an error.
		h.respondSharing(w, scope, home.ID)
		return
	}
	team := shared.team
	unlock := h.lockHomeStaffing(home.ID)
	defer unlock()
	consent := home.GetAssistantProgramState().StaffingConsentFor(team.PluginID, team.BlueprintID)
	for _, role := range team.Roles {
		entry, covered := consent.Role(role.ID)
		if !covered || entry.AgentName == "" || h.agentExists(entry.AgentName) {
			continue
		}
		if _, err := h.projectStaffing.Consents().ForgetAgent(home.ID, team.PluginID, team.BlueprintID, role.ID, entry.AgentName); err != nil {
			respondSharingError(w, err)
			return
		}
	}
	h.respondSharing(w, scope, home.ID)
}

func (h *Handler) respondSharing(w http.ResponseWriter, scope projectlibrary.Scope, homeID string) {
	home, err := h.workspaceTaskStore.Get(homeID)
	if err != nil || home == nil {
		_ = orihttp.RespondConflict(w, "The Base could not be read back")
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"sharing": h.librarySharing(scope, home),
		"more_sharing": h.librarySharingMore(scope, home)})
}

func respondSharingError(w http.ResponseWriter, err error) {
	if errors.Is(err, workspace.ErrProjectStaffingConsentInvalid) {
		_ = orihttp.RespondConflict(w, "The Base's sharing changed; reload and try again")
		return
	}
	_ = orihttp.RespondConflict(w, "The Base's sharing could not be changed")
}
