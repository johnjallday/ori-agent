package calendarhttp

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/calendar"
	"github.com/johnjallday/ori-agent/internal/connections"
	"github.com/johnjallday/ori-agent/internal/maccalendar"
	"github.com/johnjallday/ori-agent/internal/meetingprep"
	"github.com/johnjallday/ori-agent/internal/session"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// countingMacHost is fakeMacHost that also counts how often the permission
// was read, so a test can tell "never started the helper" from "started it".
type countingMacHost struct {
	*fakeMacHost
	mu       sync.Mutex
	statuses int
}

func (c *countingMacHost) Status(ctx context.Context) (maccalendar.Status, error) {
	c.mu.Lock()
	c.statuses++
	c.mu.Unlock()
	return c.fakeMacHost.Status(ctx)
}

func (c *countingMacHost) statusCount() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.statuses
}

// varMacStore is stubMacStore whose calendar list a test can change, as when
// an account is removed from the Mac.
type varMacStore struct {
	stubMacStore
	mu   sync.Mutex
	keep map[string]bool // nil keeps every calendar
}

func (s *varMacStore) Calendars() ([]maccalendar.RawCalendar, error) {
	all, _ := s.stubMacStore.Calendars()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.keep == nil {
		return all, nil
	}
	var out []maccalendar.RawCalendar
	for _, c := range all {
		if s.keep[c.ID] {
			out = append(out, c)
		}
	}
	return out, nil
}

// Events keeps only the events overlapping the window, as EventKit's
// predicate does (stubMacStore returns its whole week).
func (s *varMacStore) Events(start, end time.Time, calendarIDs []string) ([]maccalendar.RawEvent, error) {
	all, err := s.stubMacStore.Events(start, end, calendarIDs)
	if err != nil {
		return nil, err
	}
	var out []maccalendar.RawEvent
	for _, e := range all {
		if e.End.After(start) && e.Start.Before(end) {
			out = append(out, e)
		}
	}
	return out, nil
}

func (s *varMacStore) only(ids ...string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.keep = map[string]bool{}
	for _, id := range ids {
		s.keep[id] = true
	}
}

// askedPrepStore would report every meeting prepared, and counts lookups.
type askedPrepStore struct {
	fakeTodayPrepStore
	asked int
}

func (s *askedPrepStore) GetByKey(context.Context, meetingprep.Key) (*meetingprep.Link, error) {
	s.asked++
	return &meetingprep.Link{Status: meetingprep.StatusReady, NoteID: "note-1"}, nil
}

type sourceFixture struct {
	h          *Handler
	host       *countingMacHost
	store      *varMacStore
	conns      *connections.MacCalendarStore
	folders    *fakeFolderStore
	lister     *fakeWorkspaceLister
	background int
	connected  []string
}

// newSourceFixture is a handler with no Calendar Ops workspace, a stand-in
// for the helper (fake permission, the stub Mac's calendars served through
// the helper's real MCP tools) and a Mac connection store in a temp dir.
// "Today" is 2026-12-07 in UTC, the stub Mac's day.
func newSourceFixture(t *testing.T, access maccalendar.Access) *sourceFixture {
	t.Helper()
	restore := nowUTC
	nowUTC = func() time.Time { return time.Date(2026, 12, 7, 6, 0, 0, 0, time.UTC) }
	t.Cleanup(func() { nowUTC = restore })

	f := &sourceFixture{
		host:    &countingMacHost{fakeMacHost: newMacHost(access)},
		store:   &varMacStore{stubMacStore: stubMacStore{access: maccalendar.AccessAllowed}},
		conns:   connections.NewMacCalendarStore(t.TempDir()),
		folders: newFakeFolderStore(),
		lister:  &fakeWorkspaceLister{},
	}
	f.h = NewHandler(f.folders, f.lister, nil, nil, fakeUserProvider{id: "local"})
	f.h.SetMacCalendars(f.host)
	f.h.SetMacConnections(f.conns)
	f.h.SetOnMacConnected(func(userID string) { f.connected = append(f.connected, userID) })
	f.h.localZone = func() string { return "UTC" }
	f.h.background = func(func()) { f.background++ }
	f.h.WithConnectorStatusFn(func(string) connectorStatus { return readyStatus })
	mac := helperToolCaller(t, f.store)
	f.h.WithToolCallerFactory(func(server string) calendar.ToolCaller {
		if server == macConnectionServerName {
			return mac
		}
		return func(context.Context, string, map[string]any) (any, error) {
			return nil, errors.New("no other connector in this fixture")
		}
	})
	return f
}

func (f *sourceFixture) save(t *testing.T, ids ...string) {
	t.Helper()
	if _, err := f.conns.Save("local", ids, time.Now()); err != nil {
		t.Fatal(err)
	}
}

func (f *sourceFixture) summary(t *testing.T) portalSummaryResponse {
	t.Helper()
	w := doJSONRequest(t, f.h.PortalSummary, http.MethodGet, "/api/calendar-ops/home-portal-summary", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("summary: %d %s", w.Code, w.Body.String())
	}
	return decodeSuccess[portalSummaryResponse](t, w)
}

// readyCalendarOps adds a finished, connected Calendar Ops workspace.
func (f *sourceFixture) readyCalendarOps(t *testing.T) *agentworkspace.Workspace {
	t.Helper()
	ws := newCalendarOpsWorkspace("ws-cal")
	ws.OwnerUserID = "local"
	mapping := mutableMappingForTest()
	if err := ws.UpsertMCPBinding(agentworkspace.MCPBinding{
		ID: "cal-binding", ServerName: "google-calendar", Enabled: true,
		CapabilityMappings: []agentworkspace.CapabilityMapping{mapping},
		Config:             calendar.WriteBindingSettings(nil, calendar.BindingSettings{SelectedCalendarIDs: []string{"primary"}, Validated: true}),
	}); err != nil {
		t.Fatal(err)
	}
	f.folders.workspaces[ws.ID] = ws
	f.lister.workspaces = append(f.lister.workspaces, session.Workspace{ID: ws.ID, Name: ws.Name, OwnerUserID: "local", Status: session.WorkspaceStatusActive})
	return ws
}

func TestCalendarSource_NothingConnectedOffersTheMacWhereItCanWork(t *testing.T) {
	f := newSourceFixture(t, maccalendar.AccessNotAsked)
	resp := f.summary(t)
	if resp.Source != "" || resp.HasWorkspace || !resp.MacOffered || resp.MacAccess != "not_asked" {
		t.Fatalf("nothing connected on a Mac with the helper: %+v", resp)
	}
	// After "Don't Allow" with nothing saved, the station still learns that
	// access is off (FR31); likewise restricted, add-only, and a helper that
	// does not answer.
	for _, tc := range []struct {
		access maccalendar.Access
		err    error
		want   string
	}{
		{maccalendar.AccessDenied, nil, "denied"},
		{maccalendar.AccessRestricted, nil, "restricted"},
		{maccalendar.AccessAddOnly, nil, "add_only"},
		{maccalendar.AccessAllowed, &maccalendar.UnavailableError{Reason: maccalendar.ReasonHelperMissing}, "unavailable"},
	} {
		f.host.set(tc.access, tc.err)
		if resp := f.summary(t); resp.Source != "" || !resp.MacOffered || resp.MacAccess != tc.want {
			t.Fatalf("%s: %+v", tc.want, resp)
		}
	}
	f.host.set(maccalendar.AccessNotAsked, nil)
	src, err := f.h.CalendarSource(context.Background(), "local", SourceProbe)
	if err != nil || src.Connected() || src.State != SourceStateNotConnected || !src.MacOffered {
		t.Fatalf("probe: %+v %v", src, err)
	}

	f.host.set(maccalendar.AccessUnsupported, nil)
	f.host.status.Reason = maccalendar.ReasonMacOSVersion
	if resp := f.summary(t); resp.MacOffered {
		t.Fatalf("macOS 13 keeps today's path (FR24): %+v", resp)
	}

	f.host.path = ""
	if src, _ := f.h.CalendarSource(context.Background(), "local", SourceProbe); src.MacOffered {
		t.Fatal("no helper (Windows, Linux, a sandbox) keeps today's path")
	}
}

// The acceptance path on the stand-in: a saved Mac connection feeds the
// station summary and Today, with no workspace and no meeting prep.
func TestMacConnection_FeedsTheSummaryAndTodayWithNoWorkspace(t *testing.T) {
	f := newSourceFixture(t, maccalendar.AccessAllowed)
	prep := &askedPrepStore{}
	f.h.SetMeetingPreps(prep)

	w := doJSONRequest(t, f.h.SaveMacConnection, http.MethodPut, "/api/calendar-ops/mac-connection",
		map[string]any{"calendar_ids": []string{"work", "home"}})
	if w.Code != http.StatusOK {
		t.Fatalf("Use these: %d %s", w.Code, w.Body.String())
	}
	if saved := decodeSuccess[macConnectionResponse](t, w); !saved.Connected || !slices.Equal(saved.CalendarIDs, []string{"work", "home"}) {
		t.Fatalf("saved: %+v", saved)
	}
	if !slices.Equal(f.connected, []string{"local"}) {
		t.Fatalf("saving tells the mission once: %v", f.connected)
	}

	resp := f.summary(t)
	if resp.Source != string(SourceMac) || resp.State != calendar.SetupReady || resp.HasWorkspace || resp.WorkspaceID != "" {
		t.Fatalf("summary: %+v", resp)
	}
	if resp.EventCount != 2 || resp.NextMeeting == nil || resp.NextMeeting.Title != "Standup[31m" {
		t.Fatalf("today's meetings from the ticked calendars: %+v next=%+v", resp, resp.NextMeeting)
	}

	agenda, err := f.h.TodayAgenda(context.Background(), "local", "", 10)
	if err != nil {
		t.Fatal(err)
	}
	if agenda.State != TodayAgendaReady || agenda.Source != string(SourceMac) || agenda.Total != 2 || agenda.Partial {
		t.Fatalf("today: %+v", agenda)
	}
	if agenda.WorkspaceID != MacSourceID || agenda.WorkspaceSlug != "" || agenda.WorkspaceName != "" || agenda.TimeZone != "UTC" {
		t.Fatalf("a Mac connection has no workspace: %+v", agenda)
	}
	for _, m := range agenda.Meetings {
		if m.PrepStatus != "" || m.PrepNoteID != "" {
			t.Fatalf("no meeting prep for a Mac connection (FR38): %+v", m)
		}
	}
	if prep.asked != 0 {
		t.Fatalf("the meeting-prep store was asked %d times for a Mac meeting", prep.asked)
	}
	if len(f.folders.workspaces) != 0 || len(f.lister.workspaces) != 0 {
		t.Fatal("connecting created a workspace")
	}
	if _, ok := f.h.PreferredCalendarAgent(context.Background()); ok {
		t.Fatal("a Mac connection creates no Scheduler preference (FR40)")
	}
}

// FR31-FR36: each state is one answer, and the helper failing is
// "temporarily unavailable", never an empty day and never "not connected".
func TestMacConnection_EveryStateIsOneAnswer(t *testing.T) {
	cases := []struct {
		name      string
		access    maccalendar.Access
		statusErr error
		keep      []string
		ticks     []string
		want      string
	}{
		{name: "denied", access: maccalendar.AccessDenied, want: MacStateAccessDenied},
		{name: "restricted", access: maccalendar.AccessRestricted, want: MacStateAccessRestricted},
		{name: "add only", access: maccalendar.AccessAddOnly, want: MacStateAccessAddOnly},
		{name: "not asked with a connection saved", access: maccalendar.AccessNotAsked, want: MacStateAccessNotAsked},
		{name: "no calendar on this Mac", access: maccalendar.AccessAllowed, keep: []string{}, want: MacStateNoCalendars},
		{name: "every ticked calendar gone", access: maccalendar.AccessAllowed, keep: []string{"bdays"}, want: MacStateCalendarsGone},
		{name: "helper unavailable", access: maccalendar.AccessAllowed, statusErr: &maccalendar.UnavailableError{Reason: maccalendar.ReasonHelperMissing}, want: string(calendar.SetupDegraded)},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newSourceFixture(t, tc.access)
			ticks := tc.ticks
			if ticks == nil {
				ticks = []string{"work", "home"}
			}
			f.save(t, ticks...)
			if tc.keep != nil {
				f.store.only(tc.keep...)
			}
			f.host.set(tc.access, tc.statusErr)

			resp := f.summary(t)
			if resp.Source != string(SourceMac) || string(resp.State) != tc.want || resp.EventCount != 0 || resp.NextMeeting != nil {
				t.Fatalf("summary: %+v", resp)
			}
			agenda, err := f.h.TodayAgenda(context.Background(), "local", "UTC", 10)
			if tc.want == string(calendar.SetupDegraded) {
				if !errors.Is(err, ErrTodayAgendaUnreadable) {
					t.Fatalf("an unavailable helper is a failed read, not a day: %+v %v", agenda, err)
				}
				return
			}
			if err != nil || agenda.State != TodayAgendaNeedsSetup || string(agenda.SetupState) != tc.want || len(agenda.Meetings) != 0 {
				t.Fatalf("today: %+v %v", agenda, err)
			}
			// The probe readers agree once a full read has seen the state.
			if src, _ := f.h.CalendarSource(context.Background(), "local", SourceProbe); src.Kind != SourceMac || src.State != tc.want {
				t.Fatalf("probe after a full read: %+v", src)
			}
		})
	}
}

func TestMacConnection_AGoneCalendarIsSkippedNotAFailure(t *testing.T) {
	f := newSourceFixture(t, maccalendar.AccessAllowed)
	f.save(t, "work", "home")
	f.store.only("work", "bdays") // "home"'s account was removed from the Mac
	agenda, err := f.h.TodayAgenda(context.Background(), "local", "UTC", 10)
	if err != nil || agenda.State != TodayAgendaReady || agenda.Partial || agenda.Total != 1 {
		t.Fatalf("the remaining ticked calendar is read, the gone one skipped: %+v %v", agenda, err)
	}
}

// FR21 and D7: a finished Calendar Ops workspace wins over a Mac connection;
// once it is in the Trash the Mac connection answers again. A workspace that
// was never finished neither counts nor hides the Mac connection (FR22).
func TestCalendarSource_PrecedenceBetweenCalendarOpsAndTheMac(t *testing.T) {
	f := newSourceFixture(t, maccalendar.AccessAllowed)
	f.save(t, "work")
	ws := f.readyCalendarOps(t)

	src, err := f.h.CalendarSource(context.Background(), "local", SourceRead)
	if err != nil || src.Kind != SourceCalendarOps || !src.Ready() || src.Workspace.ID != ws.ID {
		t.Fatalf("the finished workspace wins: %+v %v", src, err)
	}
	if resp := f.summary(t); resp.Source != string(SourceCalendarOps) || !resp.HasWorkspace || resp.WorkspaceID != ws.ID {
		t.Fatalf("summary as before: %+v", resp)
	}
	if name, ok := f.h.PreferredCalendarAgent(context.Background()); !ok || name != "Scheduler" {
		t.Fatal("a ready Calendar Ops workspace keeps the Scheduler preference")
	}

	// The workspace goes to the Trash.
	f.lister.workspaces[0].Status = session.WorkspaceStatus("trashed")
	if src, _ := f.h.CalendarSource(context.Background(), "local", SourceRead); src.Kind != SourceMac || !src.Ready() {
		t.Fatalf("the Mac connection answers again: %+v", src)
	}

	// A Calendar Ops workspace that was never finished: reported beside the
	// Mac connection, never instead of it.
	unfinished := newCalendarOpsWorkspace("ws-unfinished")
	unfinished.OwnerUserID = "local"
	f.folders.workspaces[unfinished.ID] = unfinished
	f.lister.workspaces = append(f.lister.workspaces, session.Workspace{ID: unfinished.ID, Name: "Calendar Two", OwnerUserID: "local", Status: session.WorkspaceStatusActive})
	src, _ = f.h.CalendarSource(context.Background(), "local", SourceRead)
	if src.Kind != SourceMac || !src.Ready() || src.Unfinished == nil || src.Unfinished.ID != unfinished.ID {
		t.Fatalf("an unfinished workspace does not hide the Mac connection: %+v", src)
	}

	// With no Mac connection it reads exactly as before: its setup state.
	if err := f.conns.Delete("local"); err != nil {
		t.Fatal(err)
	}
	resp := f.summary(t)
	if resp.Source != "" || !resp.HasWorkspace || resp.WorkspaceID != unfinished.ID || resp.State != calendar.SetupConnectorMissing {
		t.Fatalf("an unfinished workspace alone: %+v", resp)
	}
}

func TestCalendarSource_AFinishedWorkspaceWinsOverANewerUnfinishedOne(t *testing.T) {
	f := newSourceFixture(t, maccalendar.AccessAllowed)
	ready := f.readyCalendarOps(t)
	ready.UpdatedAt = time.Now().Add(-time.Hour)
	newer := newCalendarOpsWorkspace("ws-newer")
	newer.OwnerUserID, newer.UpdatedAt = "local", time.Now()
	f.folders.workspaces[newer.ID] = newer
	f.lister.workspaces = append(f.lister.workspaces, session.Workspace{ID: newer.ID, Name: "Calendar Two", OwnerUserID: "local", Status: session.WorkspaceStatusActive})
	src, _ := f.h.CalendarSource(context.Background(), "local", SourceProbe)
	if src.Kind != SourceCalendarOps || src.Workspace.ID != ready.ID {
		t.Fatalf("a newer duplicate that was never finished does not hide the finished one: %+v", src)
	}
}

// The summary names the HQ's Calendar station as the door wherever the Mac
// path applies (the Home portal's button, FR48), and nowhere else.
func TestPortalSummary_NamesTheCalendarStationOnTheMacPath(t *testing.T) {
	const station = "/workspaces/my-hq?station=calendar-ops"
	f := newSourceFixture(t, maccalendar.AccessNotAsked)
	f.h.SetCalendarStationURL(func(context.Context) string { return station })
	if resp := f.summary(t); resp.StationURL != station {
		t.Fatalf("nothing connected on a Mac: %+v", resp)
	}
	f.host.set(maccalendar.AccessAllowed, nil)
	f.save(t, "work")
	if resp := f.summary(t); resp.Source != string(SourceMac) || resp.StationURL != station {
		t.Fatalf("a Mac connection: %+v", resp)
	}
	f.readyCalendarOps(t)
	if resp := f.summary(t); resp.Source != string(SourceCalendarOps) || resp.StationURL != "" {
		t.Fatalf("a Calendar Ops workspace keeps its own console: %+v", resp)
	}
}

func TestCalendarSource_AnotherUserSeesNoConnectionTheyDidNotMake(t *testing.T) {
	f := newSourceFixture(t, maccalendar.AccessAllowed)
	f.save(t, "work")
	src, err := f.h.CalendarSource(context.Background(), "someone-else", SourceRead)
	if err != nil || src.Connected() || src.Mac != nil {
		t.Fatalf("another user: %+v %v", src, err)
	}
}

// The readers that run on every page load (the Calendar card, the missions)
// probe: they never start the helper, and a probe with nothing remembered asks
// for one background refresh instead.
func TestCalendarSource_ProbeNeverStartsTheHelper(t *testing.T) {
	f := newSourceFixture(t, maccalendar.AccessDenied)
	f.save(t, "work")

	src, err := f.h.CalendarSource(context.Background(), "local", SourceProbe)
	if err != nil || src.Kind != SourceMac || src.State != string(calendar.SetupReady) {
		t.Fatalf("with nothing remembered a saved connection reads as connected: %+v %v", src, err)
	}
	if f.host.statusCount() != 0 {
		t.Fatalf("a probe read the permission %d times", f.host.statusCount())
	}
	if f.background != 1 {
		t.Fatalf("a probe with nothing remembered asks for one refresh, got %d", f.background)
	}
	_, _ = f.h.CalendarSource(context.Background(), "local", SourceProbe)
	if f.background != 1 {
		t.Fatalf("a refresh already under way is not asked for again: %d", f.background)
	}

	// The refresh (here run by hand) is a full read; probes then agree with it.
	f.h.refreshMacSource("local")
	if src, _ := f.h.CalendarSource(context.Background(), "local", SourceProbe); src.State != MacStateAccessDenied {
		t.Fatalf("after the refresh the probe says what the full read saw: %+v", src)
	}
	if f.host.statusCount() != 1 {
		t.Fatalf("only the refresh read the permission: %d", f.host.statusCount())
	}
}

func TestMacConnection_UseTheseRefusesWhatItCannotSave(t *testing.T) {
	f := newSourceFixture(t, maccalendar.AccessAllowed)
	put := func(ids []string) (int, string) {
		w := doJSONRequest(t, f.h.SaveMacConnection, http.MethodPut, "/api/calendar-ops/mac-connection", map[string]any{"calendar_ids": ids})
		return w.Code, w.Body.String()
	}
	if code, body := put([]string{" ", ""}); code != http.StatusBadRequest {
		t.Fatalf("no ticked calendar: %d %s", code, body)
	}
	if code, body := put([]string{"work", "not-on-this-mac"}); code != http.StatusBadRequest {
		t.Fatalf("a calendar this Mac does not have: %d %s", code, body)
	}
	f.host.set(maccalendar.AccessDenied, nil)
	if code, body := put([]string{"work"}); code != http.StatusConflict {
		t.Fatalf("access off: %d %s", code, body)
	}
	f.host.path = ""
	if code, body := put([]string{"work"}); code != http.StatusConflict {
		t.Fatalf("where the connector cannot work: %d %s", code, body)
	}
	if _, ok, _ := f.conns.Get("local"); ok || len(f.connected) != 0 {
		t.Fatal("a refused save saved something or told the mission")
	}
}

func TestMacConnection_CardTicksAndDisconnect(t *testing.T) {
	f := newSourceFixture(t, maccalendar.AccessNotAsked)
	list := func() macCalendarsResponse {
		w := doJSONRequest(t, f.h.MacCalendars, http.MethodGet, "/api/calendar-ops/mac-calendars", nil)
		if w.Code != http.StatusOK {
			t.Fatalf("calendars: %d %s", w.Code, w.Body.String())
		}
		return decodeSuccess[macCalendarsResponse](t, w)
	}
	if resp := list(); resp.Access != string(maccalendar.AccessNotAsked) || len(resp.Calendars) != 0 || f.host.requests != 0 {
		t.Fatalf("before Allow nothing is listed and nothing asked: %+v", resp)
	}

	f.host.set(maccalendar.AccessAllowed, nil)
	ticked := func(resp macCalendarsResponse) []string {
		var out []string
		for _, c := range resp.Calendars {
			if c.Ticked {
				out = append(out, c.ID)
			}
		}
		slices.Sort(out)
		return out
	}
	resp := list()
	if len(resp.Calendars) != 5 || resp.Connected {
		t.Fatalf("every calendar, not yet connected: %+v", resp)
	}
	if got := ticked(resp); !slices.Equal(got, []string{"home", "untitled", "work"}) {
		t.Fatalf("birthdays and subscribed start unticked (FR26): %v", got)
	}

	f.save(t, "work")
	if got := ticked(list()); !slices.Equal(got, []string{"work"}) {
		t.Fatalf("Calendars shows the saved ticks: %v", got)
	}

	w := doJSONRequest(t, f.h.DeleteMacConnection, http.MethodDelete, "/api/calendar-ops/mac-connection", nil)
	if w.Code != http.StatusOK || decodeSuccess[macConnectionResponse](t, w).Connected {
		t.Fatalf("disconnect: %d %s", w.Code, w.Body.String())
	}
	if resp := f.summary(t); resp.Source != "" || !resp.MacOffered {
		t.Fatalf("after Disconnect the station offers Connect calendar again: %+v", resp)
	}
	w = doJSONRequest(t, f.h.GetMacConnection, http.MethodGet, "/api/calendar-ops/mac-connection", nil)
	if decodeSuccess[macConnectionResponse](t, w).Connected {
		t.Fatal("still connected after Disconnect")
	}
	// macOS does not ask twice: connecting again goes straight to the card.
	if resp := list(); len(resp.Calendars) != 5 || f.host.requests != 0 {
		t.Fatalf("reconnecting lists the calendars with no new request: %+v", resp)
	}
}

// The Mac connection is read-only and has no workspace: no route that
// creates or changes an event, and no meeting prep, can reach it, and an event
// proposed by blueprint intake stays shown but disabled (FR41).
func TestMacConnection_ReachesNoWriteAndNoPrep(t *testing.T) {
	f := newSourceFixture(t, maccalendar.AccessAllowed)
	f.save(t, "work")
	for _, workspaceID := range []string{"", MacSourceID, "hq"} {
		if ok, reason, err := f.h.IntakeCreateAvailability(context.Background(), workspaceID); ok || err != nil || reason == "" {
			t.Fatalf("intake on %q: ok=%v reason=%q err=%v", workspaceID, ok, reason, err)
		}
	}
	for _, path := range []string{"/api/calendar-ops/mutations/preview", "/api/calendar-ops/events/prepare"} {
		handler := f.h.Preview
		if path == "/api/calendar-ops/events/prepare" {
			handler = f.h.Prepare
		}
		w := doJSONRequest(t, handler, http.MethodPost, path, map[string]any{
			"workspace_id": MacSourceID, "operation": "create_event", "calendar_id": "work", "event_id": "standup",
			"title": "x", "start_time": "2026-12-07T10:00:00Z", "end_time": "2026-12-07T11:00:00Z",
		})
		if w.Code < 400 {
			t.Fatalf("%s reached the Mac connection: %d %s", path, w.Code, w.Body.String())
		}
	}
}

func TestMacConnection_TodayIsThisMacsDay(t *testing.T) {
	f := newSourceFixture(t, maccalendar.AccessAllowed)
	f.save(t, "work")
	f.h.localZone = func() string { return "Pacific/Kiritimati" } // UTC+14: Dec 7 06:00 UTC is Dec 7 20:00 there
	agenda, err := f.h.TodayAgenda(context.Background(), "local", "America/Los_Angeles", 10)
	if err != nil {
		t.Fatal(err)
	}
	if agenda.TimeZone != "Pacific/Kiritimati" {
		t.Fatalf("today is this Mac's day, not the brief's zone: %+v", agenda)
	}
}

func TestLocalZoneName_IsAZoneGoCanLoadOrNothing(t *testing.T) {
	t.Setenv("TZ", "Europe/Berlin")
	if got := localZoneName(); got != "Europe/Berlin" {
		t.Fatalf("TZ names the zone: %q", got)
	}
	t.Setenv("TZ", "Not/AZone")
	if got := localZoneName(); got != "" {
		if _, err := time.LoadLocation(got); err != nil {
			t.Fatalf("an unloadable zone was returned: %q", got)
		}
	}
}
