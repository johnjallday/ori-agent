package calendarhttp

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/calendar"
	"github.com/johnjallday/ori-agent/internal/connections"
	"github.com/johnjallday/ori-agent/internal/maccalendar"
	"github.com/johnjallday/ori-agent/internal/mcp"
)

// macHelperProcessEnv turns this test binary into a stand-in helper: started
// with it set, the binary serves the helper's MCP tools over stdio from
// stubMacStore instead of running tests. That lets the registry start a real
// process, watch it crash or hang, and start it again, with no calendar
// framework anywhere near it.
const (
	macHelperProcessEnv = "CALENDARHTTP_TEST_MAC_HELPER"
	macHelperMarkerEnv  = "CALENDARHTTP_TEST_MAC_HELPER_MARKER"
)

// macHelperEnvNames are the variables this stand-in reads from Ori's
// environment, declared as a real stand-in's are (Location.EnvNames).
var macHelperEnvNames = []string{macHelperProcessEnv, macHelperMarkerEnv}

func TestMain(m *testing.M) {
	if mode := os.Getenv(macHelperProcessEnv); mode != "" {
		os.Exit(runTestMacHelper(mode))
	}
	os.Exit(m.Run())
}

func runTestMacHelper(mode string) int {
	store := faultyMacStore{stubMacStore: stubMacStore{access: maccalendar.AccessAllowed}, mode: mode, marker: os.Getenv(macHelperMarkerEnv)}
	return maccalendar.Run(context.Background(), []string{maccalendar.CommandMCP}, store,
		maccalendar.RunOptions{Location: time.UTC}, os.Stdout, os.Stderr)
}

// faultyMacStore misbehaves the way a helper can: it dies in the middle of a
// read (once, or every time), or it hangs.
type faultyMacStore struct {
	stubMacStore
	mode   string
	marker string
}

func (s faultyMacStore) Events(start, end time.Time, ids []string) ([]maccalendar.RawEvent, error) {
	switch s.mode {
	case "crash-once":
		if _, err := os.Stat(s.marker); err != nil {
			_ = os.WriteFile(s.marker, []byte("crashed"), 0o600)
			os.Exit(3)
		}
	case "crash-always":
		os.Exit(3)
	case "slow":
		// Well past the test's call timeout; short, because the test run
		// waits for the child to let go of its output before it finishes.
		time.Sleep(3 * time.Second)
	}
	return s.stubMacStore.Events(start, end, ids)
}

// newMacProcessHandler is a ready Calendars on this Mac workspace whose helper
// is this test binary, misbehaving as mode says.
func newMacProcessHandler(t *testing.T, mode string) (*Handler, string) {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(macHelperProcessEnv, mode)
	t.Setenv(macHelperMarkerEnv, filepath.Join(t.TempDir(), "crashed"))

	h, ws, _ := newMacSetupHandler(t, newMacHost(maccalendar.AccessAllowed))
	h.registry.SetBuiltinCommand(maccalendar.BuiltinCommand, func() (string, []string, error) { return exe, macHelperEnvNames, nil })
	t.Cleanup(func() { _ = h.registry.StopAll() })
	doJSONRequest(t, h.Connector, http.MethodPost, "/api/calendar-ops/setup/connector",
		map[string]any{"workspace_id": ws.ID, "preset_id": calendar.MacCalendarsPresetID})
	binding, _ := findCalendarBinding(ws)
	binding.Config = calendar.WriteBindingSettings(binding.Config, calendar.BindingSettings{SelectedCalendarIDs: []string{"work", "home"}, Validated: true})
	if err := ws.UpsertMCPBinding(*binding); err != nil {
		t.Fatal(err)
	}
	return h, "/api/calendar-ops/events?workspace_id=" + ws.ID + "&start=2026-12-07T00:00:00Z&end=2026-12-08T00:00:00Z"
}

// newStationProcessHandler is a handler whose station Mac connection reads
// through a real helper process (this test binary, misbehaving as mode says)
// in the station's private registry.
func newStationProcessHandler(t *testing.T, mode string) *Handler {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(macHelperProcessEnv, mode)
	t.Setenv(macHelperMarkerEnv, filepath.Join(t.TempDir(), "crashed"))
	restore := nowUTC
	nowUTC = func() time.Time { return time.Date(2026, 12, 7, 6, 0, 0, 0, time.UTC) }
	t.Cleanup(func() { nowUTC = restore })

	host := newMacHost(maccalendar.AccessAllowed)
	host.path, host.envNames = exe, macHelperEnvNames
	h, _, _ := newMacSetupHandler(t, host)
	h.lister = &fakeWorkspaceLister{}
	h.localZone = func() string { return "UTC" }
	h.background = func(func()) {}
	conns := connections.NewMacCalendarStore(t.TempDir())
	h.SetMacConnections(conns)
	t.Cleanup(func() { _ = h.StopMacConnection() })
	if _, err := conns.Save("local", []string{"work", "home"}, time.Now()); err != nil {
		t.Fatal(err)
	}
	return h
}

// The station's Mac connection runs the helper in a registry of its own: it
// needs no entry in Ori's MCP config, and it adds none, so no agent can list
// the helper or attach it to a workspace (D2, D6).
func TestStationMacConnection_ReadsThroughItsOwnHelperAndRegistersNothing(t *testing.T) {
	h := newStationProcessHandler(t, "ok")
	w := doJSONRequest(t, h.PortalSummary, http.MethodGet, "/api/calendar-ops/home-portal-summary", nil)
	resp := decodeSuccess[portalSummaryResponse](t, w)
	if resp.Source != string(SourceMac) || resp.State != calendar.SetupReady || resp.EventCount == 0 {
		t.Fatalf("summary through the station's helper: %+v (%s)", resp, w.Body.String())
	}
	for _, name := range []string{calendar.MacCalendarsServerName, macConnectionServerName} {
		if _, err := h.config.GetServer(name); err == nil {
			t.Fatalf("the station wrote %q into Ori's MCP config", name)
		}
		if _, err := h.registry.GetServer(name); err == nil {
			t.Fatalf("the station registered %q in the shared registry", name)
		}
	}
	if len(h.registry.ListServers()) != 0 {
		t.Fatalf("shared registry: %+v", h.registry.ListServers())
	}
	// Disconnect stops it.
	doJSONRequest(t, h.DeleteMacConnection, http.MethodDelete, "/api/calendar-ops/mac-connection", nil)
	if status, err := h.station.registry.GetServerStatus(macConnectionServerName); err == nil && status == mcp.StatusRunning {
		t.Fatal("the helper still runs after Disconnect")
	}
}

func TestStationMacConnection_AHelperThatKeepsCrashingIsTemporarilyUnavailable(t *testing.T) {
	h := newStationProcessHandler(t, "crash-always")
	agenda, err := h.TodayAgenda(context.Background(), "local", "UTC", 10)
	if !errors.Is(err, ErrTodayAgendaUnreadable) {
		t.Fatalf("a crashing helper is a failed read, never an empty day: %+v %v", agenda, err)
	}
}

func TestMacHelper_CrashMidReadIsRestartedAndTheDayIsComplete(t *testing.T) {
	h, path := newMacProcessHandler(t, "crash-once")
	w := doJSONRequest(t, h.Events, http.MethodGet, path, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("status %d %s", w.Code, w.Body.String())
	}
	events := decodeSuccess[eventsResponse](t, w).Events
	calendars := map[string]bool{}
	for _, e := range events {
		calendars[e.CalendarID] = true
	}
	if !calendars["work"] || !calendars["home"] {
		t.Fatalf("after one crash both calendars must still be read; got %+v", events)
	}
}

func TestMacHelper_CrashingEveryTimeIsUnavailableNotAnEmptyDay(t *testing.T) {
	h, path := newMacProcessHandler(t, "crash-always")
	w := doJSONRequest(t, h.Events, http.MethodGet, path, nil)
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("status %d %s, want 503", w.Code, w.Body.String())
	}
	// Set aside: the next read answers at once instead of restarting a
	// helper that keeps dying.
	start := time.Now()
	if w = doJSONRequest(t, h.Events, http.MethodGet, path, nil); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("second read: %d", w.Code)
	}
	if took := time.Since(start); took > time.Second {
		t.Fatalf("a set-aside helper took %v to report unavailable", took)
	}
}

func TestMacHelper_SlowHelperIsUnavailableWithoutWaitingOncePerCalendar(t *testing.T) {
	restore := macCallTimeout
	macCallTimeout = 500 * time.Millisecond
	t.Cleanup(func() { macCallTimeout = restore })

	h, path := newMacProcessHandler(t, "slow")
	start := time.Now()
	w := doJSONRequest(t, h.Events, http.MethodGet, path, nil)
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("status %d %s, want 503", w.Code, w.Body.String())
	}
	// One timeout, not one per selected calendar, and no retry of a hang.
	if took := time.Since(start); took > 3*macCallTimeout+2*time.Second {
		t.Fatalf("took %v", took)
	}
}
