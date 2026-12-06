// The one answer to "where does this user's calendar come from?" (FR21).
//
// Every reader asks CalendarSource and none works it out alone: the station
// and Home portal summary, Today, the Daily Brief, the assistant's Calendar
// card, chat's preference for the Scheduler, and the missions' "calendar
// connected" check. The order is:
//
//  1. A Calendar Ops workspace whose setup was finished (an enabled calendar
//     binding with a valid mapping). It answers exactly as it did before the
//     Mac connection existed (D7), including its own connector trouble.
//  2. Otherwise the user's connection to the calendars on this Mac, kept in
//     Ori's data dir (internal/connections), never on a workspace.
//  3. Otherwise nothing is connected. A Calendar Ops workspace that was never
//     finished is reported beside that answer (FR22), never as the answer.
//
// A Mac connection has no workspace: its reads are keyed by user and by a
// fixed binding ID, it has no meeting prep (FR38), and its meetings carry
// MacSourceID where a Calendar Ops meeting carries its workspace ID.
package calendarhttp

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/calendar"
	"github.com/johnjallday/ori-agent/internal/connections"
	"github.com/johnjallday/ori-agent/internal/maccalendar"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// SourceKind says where a user's calendar comes from.
type SourceKind string

const (
	// SourceNone: nothing is connected.
	SourceNone SourceKind = ""
	// SourceCalendarOps: a finished Calendar Ops workspace.
	SourceCalendarOps SourceKind = "calendar_ops"
	// SourceMac: the user's connection to the calendars on this Mac.
	SourceMac SourceKind = "mac"
)

// MacSourceID stands where a Calendar Ops meeting carries its workspace ID
// (the Daily Brief's references, Today's grounding): the Mac connection has no
// workspace, and this cannot collide with a workspace's ID.
const MacSourceID = calendar.MacCalendarsServerName

// macBindingID keys the Mac connection's reads in the read cache, where a
// Calendar Ops read is keyed by its binding.
const macBindingID = "mac-connection"

// Source states. Ready and degraded are calendar.SetupReady and
// calendar.SetupDegraded; a Calendar Ops source otherwise reports its own
// setup state. The values are contract strings shared with the pages.
const (
	// SourceStateNotConnected: nothing is connected.
	SourceStateNotConnected = "not_connected"
	// MacStateAccessDenied: the person refused, or switched Ori off in System
	// Settings (FR31). macOS will not ask again.
	MacStateAccessDenied = "access_denied"
	// MacStateAccessRestricted: the Mac's administrator does not allow it (FR32).
	MacStateAccessRestricted = "access_restricted"
	// MacStateAccessAddOnly: macOS granted adding events, not reading (FR33).
	MacStateAccessAddOnly = "access_add_only"
	// MacStateAccessNotAsked: a saved connection whose permission reads "not
	// asked", as after a build signed differently (FR34). The ticks are kept.
	MacStateAccessNotAsked = "access_not_asked"
	// MacStateNoCalendars: access is allowed and this Mac has no calendar (FR35).
	MacStateNoCalendars = "no_calendars"
	// MacStateCalendarsGone: none of the ticked calendars exists any more (FR36).
	MacStateCalendarsGone = "calendars_gone"
)

// SourceDepth is how far CalendarSource looks.
type SourceDepth int

const (
	// SourceProbe reads stored facts only (the workspaces, the connection file)
	// and what the last full read saw. It never starts the helper or a
	// connector, so a reader that runs on every page load can use it.
	SourceProbe SourceDepth = iota
	// SourceRead also checks the connection live: the Calendar Ops connector's
	// status, or the macOS permission and the calendars still on this Mac. The
	// result can then be read through.
	SourceRead
)

// CalendarSource is the answer to "where does this user's calendar come from?".
type CalendarSource struct {
	Kind SourceKind
	// State is the one readiness answer every reader shows (see the constants
	// above, and calendar.SetupState for a Calendar Ops source).
	State string
	// Workspace is the Calendar Ops workspace that answers (Kind calendar_ops).
	Workspace *agentworkspace.Workspace
	// Unfinished is a Calendar Ops workspace that exists but was never
	// finished, when no Calendar Ops workspace answers. It never counts as
	// connected and never hides a Mac connection (FR22). UnfinishedState is its
	// setup state, known at SourceRead.
	Unfinished      *agentworkspace.Workspace
	UnfinishedState calendar.SetupState
	// Mac is the saved connection (Kind mac).
	Mac *connections.MacCalendarConnection
	// MacOffered: the calendars on this Mac can be connected here (FR15), so
	// "Connect calendar" starts the station's own flow rather than the
	// workspace creator. Reported only when nothing is connected.
	MacOffered bool
	// MacAccess is the macOS permission (maccalendar.Access values, or
	// "unavailable") when nothing is connected and MacOffered, at SourceRead.
	MacAccess string

	// gw is what reads go through, set at SourceRead when State is ready.
	gw *gatewayContext
	// gwErr and unfinishedErr are the Calendar Ops gateway's own failure for
	// Workspace and Unfinished, so readers keep telling a setup state from a
	// lookup race exactly as before.
	gwErr         *gatewayError
	unfinishedErr *gatewayError
}

// Connected reports whether a calendar is connected: a finished Calendar Ops
// workspace or a saved Mac connection, whatever its live state.
func (s CalendarSource) Connected() bool { return s.Kind != SourceNone }

// Ready reports whether the calendar can be read now.
func (s CalendarSource) Ready() bool { return s.State == string(calendar.SetupReady) }

// MacConnectionStore keeps each user's connection to the calendars on this
// Mac (connections.MacCalendarStore in production).
type MacConnectionStore interface {
	Get(userID string) (connections.MacCalendarConnection, bool, error)
	Save(userID string, calendarIDs []string, now time.Time) (connections.MacCalendarConnection, error)
	Delete(userID string) error
}

// SetMacConnections gives the handler the store of Mac connections. Without
// it, no user has a Mac connection.
func (h *Handler) SetMacConnections(store MacConnectionStore) {
	h.macConnections = store
}

// SetCalendarStationURL tells the handler how to find the Personal HQ's
// Calendar station link, which surfaces outside the HQ (the Home portal) use
// as their door. It is read on each summary, so an HQ built later is found.
func (h *Handler) SetCalendarStationURL(fn func(ctx context.Context) string) {
	h.stationURL = fn
}

func (h *Handler) calendarStationURL(ctx context.Context) string {
	if h == nil || h.stationURL == nil {
		return ""
	}
	return h.stationURL(ctx)
}

// SetOnMacConnected is told each time a user saves a Mac connection, the first
// time and every change of ticks. The "Connect your calendar" mission
// completes from it (FR48).
func (h *Handler) SetOnMacConnected(fn func(userID string)) {
	h.onMacConnected = fn
}

// CalendarSource answers where userID's calendar comes from. The error is
// reserved for failures a reader must report as a gap (the connection file
// cannot be read, the current user cannot be resolved); every connection
// state, including the helper being unavailable, is a State.
func (h *Handler) CalendarSource(ctx context.Context, userID string, depth SourceDepth) (CalendarSource, error) {
	out := CalendarSource{State: SourceStateNotConnected}
	if h == nil {
		return out, nil
	}
	userID = normalizeSourceUser(userID)

	finished, unfinished := h.calendarOpsWorkspaces(ctx, userID)
	if ws := finished; ws != nil {
		out.Kind, out.Workspace = SourceCalendarOps, ws
		if depth == SourceProbe {
			// The stored facts the Calendar card and the missions read before
			// this resolver existed: a finished binding is connected, whatever
			// its connector says right now.
			out.State = string(calendar.SetupReady)
			return out, nil
		}
		gw, gerr := h.resolveGateway(ctx, ws.ID)
		if gerr != nil {
			out.State, out.gwErr = string(gerr.code), gerr
			return out, nil
		}
		out.State, out.gw = string(calendar.SetupReady), gw
		return out, nil
	}
	if ws := unfinished; ws != nil {
		out.Unfinished = ws
		if depth == SourceRead {
			// The gateway's own refusal, so an unfinished workspace reads
			// exactly as it did before: its setup state, or a lookup race.
			if _, gerr := h.resolveGateway(ctx, ws.ID); gerr != nil {
				out.unfinishedErr = gerr
				if isSetupStateRefusal(gerr) {
					out.UnfinishedState = calendar.SetupState(gerr.code)
				}
			}
		}
	}

	if h.macConnections != nil {
		conn, has, err := h.macConnections.Get(userID)
		if err != nil {
			return out, err
		}
		if has {
			out.Kind, out.Mac = SourceMac, &conn
			if depth == SourceProbe {
				out.State = h.probeMacState(userID)
				return out, nil
			}
			h.readMacSource(ctx, userID, &out)
			h.rememberMacState(userID, out.State)
			return out, nil
		}
	}

	if depth == SourceProbe {
		out.MacOffered = h.macOfferedProbe()
	} else {
		out.MacOffered, out.MacAccess = h.macOfferedWithAccess(ctx)
	}
	return out, nil
}

// macOfferedWithAccess is macOffered plus the permission it read: with nothing
// connected the station still says "access is off" after a "Don't Allow"
// (FR31-FR33). The access is "unavailable" when the helper did not answer.
func (h *Handler) macOfferedWithAccess(ctx context.Context) (bool, string) {
	if h.mac == nil || h.mac.Locate().Path == "" {
		return false, ""
	}
	ctx, cancel := context.WithTimeout(ctx, macStatusBudget)
	defer cancel()
	status, err := h.mac.Status(ctx)
	if err != nil {
		return true, macAccessUnavailable
	}
	h.rememberMacSupport(status)
	if status.Access == maccalendar.AccessUnsupported {
		return false, ""
	}
	return true, string(status.Access)
}

// CalendarOpsFinished reports whether a Calendar Ops workspace's setup was
// finished: it carries an enabled MCP binding whose calendar mapping can list
// calendars and events. This is the stored fact the Calendar card and the
// missions always read as "Calendar Ops is connected"; the gateway's stricter
// checks (a well-formed mapping, a connected connector) are the workspace's
// live state, not whether it counts. A workspace without one was never
// finished: it does not count as connected and does not hide a Mac
// connection (FR22).
func CalendarOpsFinished(ws *agentworkspace.Workspace) bool {
	if ws == nil {
		return false
	}
	for _, binding := range ws.GetMCPBindings() {
		if !binding.Enabled {
			continue
		}
		mapping, ok := binding.FindCapabilityMapping(calendar.CapabilityKey)
		if !ok {
			continue
		}
		if _, calendars := mapping.Operation(calendar.OpListCalendars); !calendars {
			continue
		}
		if _, events := mapping.Operation(calendar.OpListEvents); events {
			return true
		}
	}
	return false
}

// calendarOpsWorkspaces finds the user's active, owned Calendar Ops
// workspaces the way ActiveWorkspace does, and returns the most recently
// updated finished one and the most recently updated unfinished one. A
// finished workspace answers even when a newer duplicate was never finished.
func (h *Handler) calendarOpsWorkspaces(ctx context.Context, userID string) (finished, unfinished *agentworkspace.Workspace) {
	if h == nil || h.lister == nil || h.folders == nil {
		return nil, nil
	}
	all, err := h.lister.ListWorkspaces(ctx)
	if err != nil {
		return nil, nil
	}
	wantOwner := normalizeSourceUser(userID)
	for _, w := range all {
		if w.IsGroup() || (w.Status != "" && w.Status != session.WorkspaceStatusActive) {
			continue
		}
		owner := strings.TrimSpace(w.OwnerUserID)
		if owner == "" {
			owner = userprofile.LocalUserID
		}
		if !strings.EqualFold(owner, wantOwner) {
			continue
		}
		full, err := h.folders.GetFolderWorkspace(w.ID)
		if err != nil || full == nil || !full.IsFromTemplate(CalendarOpsTemplateID) {
			continue
		}
		pick := &unfinished
		if CalendarOpsFinished(full) {
			pick = &finished
		}
		if *pick == nil || full.UpdatedAt.After((*pick).UpdatedAt) {
			*pick = full
		}
	}
	return finished, unfinished
}

// readMacSource checks a saved Mac connection live: the permission, then the
// calendars still on this Mac. A helper that is missing, crashed or slow is
// degraded ("temporarily unavailable"), never an empty day and never "not
// connected".
func (h *Handler) readMacSource(ctx context.Context, userID string, out *CalendarSource) {
	out.State = string(calendar.SetupDegraded)
	if h.mac == nil {
		return
	}
	statusCtx, cancel := context.WithTimeout(ctx, macStatusBudget)
	status, err := h.mac.Status(statusCtx)
	cancel()
	if err != nil {
		return
	}
	h.rememberMacSupport(status)
	switch status.Access {
	case maccalendar.AccessAllowed:
	case maccalendar.AccessDenied:
		out.State = MacStateAccessDenied
		return
	case maccalendar.AccessRestricted:
		out.State = MacStateAccessRestricted
		return
	case maccalendar.AccessAddOnly:
		out.State = MacStateAccessAddOnly
		return
	case maccalendar.AccessNotAsked:
		out.State = MacStateAccessNotAsked
		return
	default:
		// "unsupported" with a connection saved: the helper here cannot read
		// calendars. Nothing the person can fix from the station.
		return
	}

	gw := h.macGateway(userID, nil)
	cals, err := h.listMacCalendars(ctx, gw)
	if err != nil {
		return
	}
	if len(cals) == 0 {
		out.State = MacStateNoCalendars
		return
	}
	present := make(map[string]bool, len(cals))
	for _, c := range cals {
		present[c.ID] = true
	}
	// A ticked calendar that is gone (its account was removed from the Mac) is
	// skipped, not read and counted as a failure.
	var ticked []string
	for _, id := range out.Mac.CalendarIDs {
		if present[id] {
			ticked = append(ticked, id)
		}
	}
	if len(ticked) == 0 {
		out.State = MacStateCalendarsGone
		return
	}
	out.State = string(calendar.SetupReady)
	out.gw = h.macGateway(userID, ticked)
}

// macGateway is the read target of a Mac connection: the helper's built-in
// mapping, the ticked calendars that still exist, and this Mac's own zone, so
// "today" is this Mac's day. It has no workspace.
func (h *Handler) macGateway(userID string, calendarIDs []string) *gatewayContext {
	zone := ""
	if h.localZone != nil {
		zone = h.localZone()
	}
	settings := calendar.BindingSettings{SelectedCalendarIDs: calendarIDs, DisplayTimeZone: zone}
	return &gatewayContext{
		UserID: userID,
		Source: SourceMac,
		Binding: &agentworkspace.MCPBinding{
			ID:         macBindingID,
			ServerName: macConnectionServerName,
			Enabled:    true,
			Config:     calendar.WriteBindingSettings(nil, settings),
		},
		Mapping: calendar.MacCalendarsMapping(),
	}
}

// listMacCalendars lists the calendars on this Mac through the helper, sharing
// the gateway's short read cache.
func (h *Handler) listMacCalendars(ctx context.Context, gw *gatewayContext) ([]calendar.Calendar, error) {
	raw, cached := h.cachedCall(ctx, gw, calendar.OpListCalendars, nil, func(ctx context.Context, call calendar.ToolCaller, op agentworkspace.OperationMapping) (any, error) {
		return listCalendarsRaw(ctx, call, op)
	})
	if cached.err != nil {
		return nil, cached.err
	}
	cals, _ := raw.([]calendar.Calendar)
	return cals, nil
}

// --- what the last full read saw --------------------------------------------

// macStateMemoTTL is how old the last full read of a user's Mac connection may
// be before a probe asks for a fresh one in the background.
const macStateMemoTTL = time.Minute

// macRefreshTimeout bounds one background refresh.
const macRefreshTimeout = 30 * time.Second

type macStateMemo struct {
	state string
	at    time.Time
}

// macMemo holds, per user, the state the last full read of their Mac
// connection saw, and per helper path whether it can read calendars here at
// all. Readers that run on every page load answer from it instead of starting
// the helper.
type macMemo struct {
	mu         sync.Mutex
	states     map[string]macStateMemo
	refreshing map[string]bool
	supported  map[string]bool
	checking   bool
}

func (h *Handler) rememberMacState(userID, state string) {
	h.memo.mu.Lock()
	defer h.memo.mu.Unlock()
	if h.memo.states == nil {
		h.memo.states = map[string]macStateMemo{}
	}
	h.memo.states[normalizeSourceUser(userID)] = macStateMemo{state: state, at: time.Now()}
}

func (h *Handler) forgetMacState(userID string) {
	h.memo.mu.Lock()
	defer h.memo.mu.Unlock()
	delete(h.memo.states, normalizeSourceUser(userID))
}

// probeMacState answers a probe of a saved Mac connection from the last full
// read. With none yet (Ori just started), the connection reads as ready: it was
// checked when it was saved. A missing or old answer starts one background
// refresh, so the next probe is current.
func (h *Handler) probeMacState(userID string) string {
	key := normalizeSourceUser(userID)
	h.memo.mu.Lock()
	memo, known := h.memo.states[key]
	stale := !known || time.Since(memo.at) > macStateMemoTTL
	start := stale && !h.memo.refreshing[key]
	if start {
		if h.memo.refreshing == nil {
			h.memo.refreshing = map[string]bool{}
		}
		h.memo.refreshing[key] = true
	}
	h.memo.mu.Unlock()

	if start {
		h.inBackground(func() {
			defer func() {
				h.memo.mu.Lock()
				delete(h.memo.refreshing, key)
				h.memo.mu.Unlock()
			}()
			h.refreshMacSource(key)
		})
	}
	if !known {
		return string(calendar.SetupReady)
	}
	return memo.state
}

// refreshMacSource runs one full read for userID outside any request. It is
// ordinary work for a settings reset: refused while a reset is fenced.
func (h *Handler) refreshMacSource(userID string) {
	if h.admissionGate != nil {
		release, err := h.admissionGate.Enter()
		if err != nil {
			return
		}
		defer release()
	}
	ctx, cancel := context.WithTimeout(context.Background(), macRefreshTimeout)
	defer cancel()
	_, _ = h.CalendarSource(ctx, userID, SourceRead)
}

// rememberMacSupport records whether the helper at the current path can read
// calendars on this Mac. It cannot change while Ori runs (it depends on the
// macOS version and on how the helper was built).
func (h *Handler) rememberMacSupport(status maccalendar.Status) {
	if h.mac == nil {
		return
	}
	path := h.mac.Locate().Path
	if path == "" {
		return
	}
	h.memo.mu.Lock()
	defer h.memo.mu.Unlock()
	if h.memo.supported == nil {
		h.memo.supported = map[string]bool{}
	}
	h.memo.supported[path] = status.Access != maccalendar.AccessUnsupported
}

// macOfferedProbe is macOffered without running the helper: the helper (or a
// named stand-in) is there, and it is not known to be unable to read calendars
// here. Not known yet, it is offered, and one background check finds out; the
// station's own summary checks before it starts anything.
func (h *Handler) macOfferedProbe() bool {
	if h.mac == nil {
		return false
	}
	path := h.mac.Locate().Path
	if path == "" {
		return false
	}
	h.memo.mu.Lock()
	supported, known := h.memo.supported[path]
	start := !known && !h.memo.checking
	if start {
		h.memo.checking = true
	}
	h.memo.mu.Unlock()
	if start {
		h.inBackground(func() {
			defer func() {
				h.memo.mu.Lock()
				h.memo.checking = false
				h.memo.mu.Unlock()
			}()
			ctx, cancel := context.WithTimeout(context.Background(), macStatusBudget)
			defer cancel()
			if status, err := h.mac.Status(ctx); err == nil {
				h.rememberMacSupport(status)
			}
		})
	}
	return !known || supported
}

// inBackground runs fn outside the caller's request (a seam for tests).
func (h *Handler) inBackground(fn func()) {
	if h.background != nil {
		h.background(fn)
		return
	}
	go fn()
}

// --- this Mac's zone --------------------------------------------------------

// localZoneName names this Mac's time zone as an IANA name ("Europe/Berlin"),
// the zone a Mac connection's "today" is computed in. It reads $TZ, then the
// /etc/localtime link macOS keeps. "" when neither names a zone Go can load;
// "today" then falls back the way it does for a Calendar Ops binding with no
// display zone.
func localZoneName() string {
	if tz := strings.TrimPrefix(strings.TrimSpace(os.Getenv("TZ")), ":"); tz != "" {
		if _, err := time.LoadLocation(tz); err == nil && tz != "Local" {
			return tz
		}
	}
	target, err := os.Readlink("/etc/localtime")
	if err != nil {
		return ""
	}
	target = filepath.ToSlash(target)
	idx := strings.LastIndex(target, "zoneinfo/")
	if idx < 0 {
		return ""
	}
	name := target[idx+len("zoneinfo/"):]
	if _, err := time.LoadLocation(name); err != nil {
		return ""
	}
	return name
}

// normalizeSourceUser is the user a connection belongs to: an empty user is
// the local single user.
func normalizeSourceUser(userID string) string {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return userprofile.LocalUserID
	}
	return userID
}

// isSetupStateRefusal reports a gateway refusal that is a setup state (409 or
// 503) rather than a lookup race (404/403) or an internal failure.
func isSetupStateRefusal(gerr *gatewayError) bool {
	return gerr != nil && (gerr.status == http.StatusConflict || gerr.status == http.StatusServiceUnavailable)
}

// ReadingCalendarIDs reports the calendars a ready source reads, in the
// user's order: for a Mac connection the ticked calendars that still exist.
func (s CalendarSource) ReadingCalendarIDs() []string {
	if s.gw == nil || s.gw.Binding == nil {
		return nil
	}
	return slices.Clone(calendar.ReadBindingSettings(s.gw.Binding.Config).SelectedCalendarIDs)
}
