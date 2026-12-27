package projectlibrary

import (
	"strings"

	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// ManagerAuthority is never constructed from an agent-supplied Home ID. The
// host runtime passes the exact attached instance it resolved; the policy
// rereads it and the Home binding on every invocation. A global agent with the
// same name, an unfilled optional role, or a local unbound attachment cannot
// acquire portfolio visibility by choosing a Home URL or invoking the service.
type ManagerAuthority struct {
	HomeID          string
	AgentInstanceID string
	AgentName       string
	// Run is set only by the host's scan-review turn, never from tool input.
	// It is excluded from JSON so proposal digests stay what they were.
	Run ManagerRunContext `json:"-"`
}

func (s *Store) authorizeManager(authority ManagerAuthority) (Scope, error) {
	if s == nil || s.workspaces == nil || s.providerEvidence == nil ||
		!validText(authority.HomeID, 160) || authority.HomeID == "" ||
		!validText(authority.AgentInstanceID, 160) || authority.AgentInstanceID == "" ||
		!validText(authority.AgentName, 160) || authority.AgentName == "" {
		return Scope{}, ErrUnavailable
	}
	home, err := s.workspaces.Get(authority.HomeID)
	if err != nil || home == nil || home.ID != authority.HomeID || home.OwnerUserID == "" ||
		home.Status == workspace.StatusTrashed || home.Status == workspace.StatusMissing {
		return Scope{}, ErrUnavailable
	}
	state := home.GetAssistantProgramState()
	if !boundManager(state, home, authority) {
		return Scope{}, ErrUnavailable
	}
	scope := Scope{OwnerUserID: home.OwnerUserID, HomeID: home.ID, ProviderID: state.Key.PluginID,
		ProgramID: state.Key.ProgramID}
	if !scope.valid() || !s.providerWritable(scope, home) {
		return Scope{}, ErrUnavailable
	}
	// A workspace-local snapshot is independent of the Home envelope; check
	// it outside the atomic Home callback, never by taking a second store lock.
	local, found, err := s.workspaces.GetWorkspaceAgent(home.ID, authority.AgentName)
	if err != nil || !found || local == nil || local.Status == types.AgentStatusDisabled {
		return Scope{}, ErrUnavailable
	}
	if _, _, err := s.readSnapshot(scope); err != nil {
		return Scope{}, err
	}
	return scope, nil
}

// BoundManagerName identifies the primary bound instance for display, not
// a role label or fallback agent. It grants no authority to act as that agent.
func BoundManagerName(home *workspace.Workspace) string {
	authority, _ := boundHomeManager(home.GetAssistantProgramState(), home)
	return authority.AgentName
}

// boundManager checks the identity on the *current Home snapshot*, and can
// safely be used inside a Home update callback without recursive store reads.
func boundManager(state *workspace.AssistantProgramState, home *workspace.Workspace, authority ManagerAuthority) bool {
	if state == nil || home == nil || state.Declaration == nil ||
		state.Key.Normalize().OwnerUserID != home.OwnerUserID || state.HomeBindings.StateRevision < 1 ||
		home.ID != authority.HomeID || home.OwnerUserID == "" {
		return false
	}
	var instance *workspace.AgentInstance
	for _, current := range home.GetAgentInstances() {
		if current.ID != authority.AgentInstanceID {
			continue
		}
		if instance != nil || strings.TrimSpace(current.Name) != authority.AgentName {
			return false
		}
		copy := current
		instance = &copy
	}
	if instance == nil || instance.RoleID == "" {
		return false
	}
	var matched int
	for _, role := range state.Declaration.Roles {
		if role.ID == instance.RoleID && role.Scope == workspace.AssistantRoleScopeHome && role.Primary && role.Required {
			for _, binding := range state.HomeBindings.Bindings {
				if binding.RoleID == role.ID && binding.AgentInstanceID == instance.ID && binding.AgentName == authority.AgentName {
					matched++
				}
			}
		}
	}
	return matched == 1
}

// UntaggedForManager is the song list's own count of songs with no tags
// (every kept song with none, passed or not) and the tags field it counted,
// for the Home's own bound primary Manager in the owner's chat
// (lead-brings-up-tags). It is read on each call, never cached; a count only.
// A scan-review turn gets nothing, and a Home without a tags field, a
// read-only one or one whose package is off counts none.
func (s *Store) UntaggedForManager(authority ManagerAuthority) (int, string, error) {
	if authority.Run != (ManagerRunContext{}) {
		return 0, "", ErrUnavailable
	}
	scope, err := s.authorizeManager(authority)
	if err != nil {
		return 0, "", err
	}
	field := s.TagsField(scope)
	if field == "" {
		return 0, "", nil
	}
	doc, _, err := s.readSnapshot(scope)
	if err != nil {
		return 0, "", err
	}
	return doc.songsToTag(field), field, nil
}

// CanReadAsManager is only a conservative tool-exposure hint. Every tool
// invocation must repeat this authorization before reading any records.
func (s *Store) CanReadAsManager(authority ManagerAuthority) bool {
	_, err := s.authorizeManager(authority)
	return err == nil
}

// SearchForManager returns at most five Home-authored catalog rows per call.
// The service fixes the page size even when a tool input requests more, and
// does not accept a root ID as a filesystem or project-access capability.
func (s *Store) SearchForManager(authority ManagerAuthority, query Search) (SearchPage, error) {
	scope, err := s.authorizeManager(authority)
	if err != nil {
		return SearchPage{}, err
	}
	query.PageSize = 5
	query.RootID = ""
	page, err := s.Query(scope, query)
	if err != nil {
		return SearchPage{}, err
	}
	if _, err := s.authorizeManager(authority); err != nil {
		return SearchPage{}, err
	}
	// The Manager is told how many songs moved, never where (FR15).
	for i := range page.Rows {
		page.Rows[i].Moved = nil
	}
	return page, nil
}

// ManagerSessions is the latest three user-authored summaries for one entry,
// never child transcripts, Ticket bodies, private decision/blocker lists or
// DAW activity. There is no agent paging into older Home history.
type ManagerSessions struct {
	Revision int64            `json:"revision"`
	Total    int              `json:"total"`
	Rows     []SessionSummary `json:"rows"`
}

func (s *Store) SessionsForManager(authority ManagerAuthority, entryID string) (ManagerSessions, error) {
	scope, err := s.authorizeManager(authority)
	if err != nil {
		return ManagerSessions{}, err
	}
	page, err := s.ListSessions(scope, entryID, 0, 0)
	if err != nil {
		return ManagerSessions{}, err
	}
	if _, err := s.authorizeManager(authority); err != nil {
		return ManagerSessions{}, err
	}
	if len(page.Rows) > 3 {
		page.Rows = page.Rows[:3]
	}
	// Session text is Home-owned, but historical child Ticket IDs are exposed
	// only by the dedicated exact-live-link handoff receipt tool. Otherwise a
	// disconnected child could bypass that tool through a saved recap.
	for i := range page.Rows {
		page.Rows[i].Handoff = nil
	}
	return ManagerSessions{Revision: page.Revision, Total: page.Total, Rows: page.Rows}, nil
}

// DetailForManager excludes directory sources and project file alternatives;
// even a root ID from a prior authorized row is not a grant to inspect files.
func (s *Store) DetailForManager(authority ManagerAuthority, entryID string) (Detail, error) {
	scope, err := s.authorizeManager(authority)
	if err != nil {
		return Detail{}, err
	}
	detail, err := s.Detail(scope, entryID)
	if err != nil {
		return Detail{}, err
	}
	if _, err := s.authorizeManager(authority); err != nil {
		return Detail{}, err
	}
	detail.Sources = nil
	detail.Row.Moved = nil
	return detail, nil
}

// AuthorizedManager resolves the primary binding from the owner's Home and
// checks it against the live local agent and installed provider.
func (s *Store) AuthorizedManager(scope Scope, home *workspace.Workspace) (ManagerAuthority, bool) {
	if home == nil || home.ID != scope.HomeID {
		return ManagerAuthority{}, false
	}
	a, ok := boundHomeManager(home.GetAssistantProgramState(), home)
	if !ok {
		return ManagerAuthority{}, false
	}
	current, err := s.authorizeManager(a)
	return a, err == nil && current == scope
}
