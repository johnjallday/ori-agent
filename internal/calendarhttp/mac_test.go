package calendarhttp

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	sdkmcp "github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/johnjallday/ori-agent/internal/calendar"
	"github.com/johnjallday/ori-agent/internal/maccalendar"
	"github.com/johnjallday/ori-agent/internal/mcp"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/setupwizard"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// fakeMacHost stands in for maccalendar.Host: no program is ever run.
type fakeMacHost struct {
	mu        sync.Mutex
	path      string
	envNames  []string
	status    maccalendar.Status
	statusErr error
	answer    maccalendar.Access
	requests  int
}

func (f *fakeMacHost) Locate() maccalendar.Location {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.path == "" {
		return maccalendar.Location{Reason: maccalendar.ReasonSandboxed}
	}
	return maccalendar.Location{Path: f.path, EnvNames: f.envNames}
}

func (f *fakeMacHost) Status(context.Context) (maccalendar.Status, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.status, f.statusErr
}

func (f *fakeMacHost) RequestAccess(context.Context) (maccalendar.Status, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.requests++
	if f.statusErr != nil {
		return maccalendar.Status{}, f.statusErr
	}
	if f.status.Access == maccalendar.AccessNotAsked {
		f.status = maccalendar.Status{Access: f.answer}
	}
	return f.status, nil
}

func (f *fakeMacHost) set(access maccalendar.Access, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.status, f.statusErr = maccalendar.Status{Access: access}, err
}

func newMacHost(access maccalendar.Access) *fakeMacHost {
	return &fakeMacHost{path: "/Applications/OriAgent.app/Contents/Resources/ori-calendar-helper", status: maccalendar.Status{Access: access}, answer: maccalendar.AccessAllowed}
}

// newMacSetupHandler wires a handler to a real MCP config and registry in a
// temp dir, so choosing the connector writes the same entry it does in the app.
func newMacSetupHandler(t *testing.T, host MacCalendarHost) (*Handler, *agentworkspace.Workspace, *mcp.ConfigManager) {
	t.Helper()
	ws := newCalendarOpsWorkspace("ws-mac")
	ws.OwnerUserID = "local"
	store := newFakeFolderStore()
	store.workspaces[ws.ID] = ws
	config := mcp.NewConfigManager(t.TempDir())
	registry := mcp.NewRegistry()
	h := NewHandler(store, &fakeWorkspaceLister{}, registry, config, fakeUserProvider{id: "local"})
	if host != nil {
		h.SetMacCalendars(host)
	}
	return h, ws, config
}

func presetIDs(presets []calendar.ConnectorPreset) []string {
	var ids []string
	for _, p := range presets {
		ids = append(ids, p.ID)
	}
	return ids
}

func TestMacConnector_OfferedOnlyWhereItCanWork(t *testing.T) {
	cases := []struct {
		name    string
		host    MacCalendarHost
		offered bool
	}{
		{name: "no helper wired (not a Mac build)", host: nil},
		{name: "sandboxed with no stand-in", host: &fakeMacHost{}},
		{name: "macOS 13", host: &fakeMacHost{path: "/x", status: maccalendar.Status{Access: maccalendar.AccessUnsupported, Reason: maccalendar.ReasonMacOSVersion}}},
		{name: "helper found, not asked yet", host: newMacHost(maccalendar.AccessNotAsked), offered: true},
		{name: "helper found but not answering", host: &fakeMacHost{path: "/x", statusErr: &maccalendar.UnavailableError{Err: errors.New("crashed")}}, offered: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h, ws, _ := newMacSetupHandler(t, tc.host)
			w := doJSONRequest(t, h.Setup, http.MethodGet, "/api/calendar-ops/setup?workspace_id="+ws.ID, nil)
			resp := decodeSuccess[setupStateResponse](t, w)
			ids := presetIDs(resp.Presets)
			if got := slices.Contains(ids, calendar.MacCalendarsPresetID); got != tc.offered {
				t.Fatalf("presets = %v, mac offered = %v, want %v", ids, got, tc.offered)
			}
			if !slices.Contains(ids, calendar.GoogleCalendarPresetID) {
				t.Fatalf("the Google connector must always be offered: %v", ids)
			}
			if !tc.offered {
				w = doJSONRequest(t, h.Connector, http.MethodPost, "/api/calendar-ops/setup/connector",
					map[string]any{"workspace_id": ws.ID, "preset_id": calendar.MacCalendarsPresetID})
				if w.Code != http.StatusBadRequest {
					t.Fatalf("choosing it anyway: status %d, want 400", w.Code)
				}
				w = doJSONRequest(t, h.Connector, http.MethodPost, "/api/calendar-ops/setup/connector",
					map[string]any{"workspace_id": ws.ID, "server_name": calendar.MacCalendarsServerName})
				if w.Code != http.StatusBadRequest {
					t.Fatalf("choosing it by server name: status %d, want 400", w.Code)
				}
			}
		})
	}
}

func TestMacConnector_ChoosingItNeedsNoMappingAndStoresNoPath(t *testing.T) {
	host := newMacHost(maccalendar.AccessNotAsked)
	h, ws, config := newMacSetupHandler(t, host)

	w := doJSONRequest(t, h.Connector, http.MethodPost, "/api/calendar-ops/setup/connector",
		map[string]any{"workspace_id": ws.ID, "preset_id": calendar.MacCalendarsPresetID})
	if w.Code != http.StatusOK {
		t.Fatalf("connector: %d %s", w.Code, w.Body.String())
	}
	resp := decodeSuccess[setupStateResponse](t, w)
	if resp.Binding == nil || resp.Binding.Kind != "mac" || !resp.Binding.BuiltInMapping || !resp.Binding.MappingValid {
		t.Fatalf("binding view: %+v", resp.Binding)
	}
	if len(resp.Binding.AllowedTools) != 0 {
		t.Fatalf("no tool may be exposed before Save: %v", resp.Binding.AllowedTools)
	}
	if resp.State != calendar.SetupAuthRequired || resp.Connector == nil || resp.Connector.Access != "not_asked" {
		t.Fatalf("state=%s connector=%+v, want auth_required waiting on access", resp.State, resp.Connector)
	}

	saved, err := config.GetServer(calendar.MacCalendarsServerName)
	if err != nil {
		t.Fatal(err)
	}
	if saved.Command != maccalendar.BuiltinCommand || strings.Contains(saved.Command, "/") || saved.URL != "" ||
		strings.Join(saved.Args, " ") != "mcp" || saved.Transport != "stdio" {
		t.Fatalf("saved MCP entry %+v: it must name the helper, never store its path", saved)
	}
	if existing := resp.ExistingConnectors; slices.ContainsFunc(existing, func(c existingConnectorView) bool { return c.Name == calendar.MacCalendarsServerName }) {
		t.Fatalf("the Mac connector must not be listed again as an existing MCP server: %+v", existing)
	}
}

// The permission joins the one setup-state derivation (deriveSetupState); the
// setup card, the wizard adapter and the gateway all read the same answer.
func TestMacConnector_PermissionStatesDriveTheSetupState(t *testing.T) {
	host := newMacHost(maccalendar.AccessNotAsked)
	h, ws, _ := newMacSetupHandler(t, host)
	doJSONRequest(t, h.Connector, http.MethodPost, "/api/calendar-ops/setup/connector",
		map[string]any{"workspace_id": ws.ID, "preset_id": calendar.MacCalendarsPresetID})

	unavailable := &maccalendar.UnavailableError{Err: errors.New("did not answer in time")}
	cases := []struct {
		access     maccalendar.Access
		err        error
		validated  bool
		wantState  calendar.SetupState
		wantAccess string
		wantGWCode string
	}{
		{access: maccalendar.AccessNotAsked, wantState: calendar.SetupAuthRequired, wantAccess: "not_asked", wantGWCode: "auth_required"},
		{access: maccalendar.AccessDenied, wantState: calendar.SetupAuthRequired, wantAccess: "denied", wantGWCode: "auth_required"},
		{access: maccalendar.AccessRestricted, wantState: calendar.SetupAuthRequired, wantAccess: "restricted", wantGWCode: "auth_required"},
		{access: maccalendar.AccessAddOnly, wantState: calendar.SetupAuthRequired, wantAccess: "add_only", wantGWCode: "auth_required"},
		{access: maccalendar.AccessAllowed, wantState: calendar.SetupValidationFailed, wantAccess: "allowed", wantGWCode: ""},
		{access: maccalendar.AccessAllowed, validated: true, wantState: calendar.SetupReady, wantAccess: "allowed", wantGWCode: ""},
		{err: unavailable, wantState: calendar.SetupAuthRequired, wantAccess: "unavailable", wantGWCode: "degraded"},
		{err: unavailable, validated: true, wantState: calendar.SetupDegraded, wantAccess: "unavailable", wantGWCode: "degraded"},
		{access: maccalendar.AccessDenied, validated: true, wantState: calendar.SetupAuthRequired, wantAccess: "denied", wantGWCode: "auth_required"},
	}
	for _, tc := range cases {
		host.set(tc.access, tc.err)
		binding, _ := findCalendarBinding(ws)
		settings := calendar.ReadBindingSettings(binding.Config)
		settings.Validated = tc.validated
		binding.Config = calendar.WriteBindingSettings(binding.Config, settings)
		_ = ws.UpsertMCPBinding(*binding)

		derived := h.deriveSetupState(ws)
		if derived.state != tc.wantState || derived.connector.Access != tc.wantAccess {
			t.Errorf("%s/%v validated=%v: state=%s access=%s, want %s/%s", tc.access, tc.err, tc.validated, derived.state, derived.connector.Access, tc.wantState, tc.wantAccess)
		}
		_, gerr := h.resolveGateway(context.Background(), ws.ID)
		gotCode := ""
		if gerr != nil {
			gotCode = gerr.code
		}
		if gotCode != tc.wantGWCode {
			t.Errorf("%s/%v: gateway code %q, want %q", tc.access, tc.err, gotCode, tc.wantGWCode)
		}
	}
}

func TestMacAccess_AsksOnlyOnAPersonsClick(t *testing.T) {
	host := newMacHost(maccalendar.AccessNotAsked)
	h, ws, _ := newMacSetupHandler(t, host)

	// Reading setup state, choosing the connector and the gateway never ask.
	doJSONRequest(t, h.Setup, http.MethodGet, "/api/calendar-ops/setup?workspace_id="+ws.ID, nil)
	doJSONRequest(t, h.Connector, http.MethodPost, "/api/calendar-ops/setup/connector",
		map[string]any{"workspace_id": ws.ID, "preset_id": calendar.MacCalendarsPresetID})
	_, _ = h.resolveGateway(context.Background(), ws.ID)
	if host.requests != 0 {
		t.Fatalf("access was requested %d times without the button", host.requests)
	}

	if w := doJSONRequest(t, h.MacAccess, http.MethodGet, "/api/calendar-ops/setup/mac-access", nil); w.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET: %d, want 405", w.Code)
	}
	w := doJSONRequest(t, h.MacAccess, http.MethodPost, "/api/calendar-ops/setup/mac-access", map[string]any{})
	if w.Code != http.StatusOK {
		t.Fatalf("POST: %d %s", w.Code, w.Body.String())
	}
	if got := decodeSuccess[macAccessResponse](t, w); got.Access != "allowed" || host.requests != 1 {
		t.Fatalf("answer %+v after %d requests", got, host.requests)
	}
	if derived := h.deriveSetupState(ws); derived.state != calendar.SetupValidationFailed {
		t.Fatalf("after Allow: state %s, want the connection test next", derived.state)
	}
}

func TestMacAccess_RefusedWhereItCannotWorkAndUnavailableWhenTheHelperFails(t *testing.T) {
	h, _, _ := newMacSetupHandler(t, &fakeMacHost{})
	if w := doJSONRequest(t, h.MacAccess, http.MethodPost, "/api/calendar-ops/setup/mac-access", nil); w.Code != http.StatusConflict {
		t.Fatalf("sandboxed: %d, want 409", w.Code)
	}
	h, _, _ = newMacSetupHandler(t, nil)
	if w := doJSONRequest(t, h.MacAccess, http.MethodPost, "/api/calendar-ops/setup/mac-access", nil); w.Code != http.StatusConflict {
		t.Fatalf("no helper: %d, want 409", w.Code)
	}

	host := newMacHost(maccalendar.AccessNotAsked)
	h, _, _ = newMacSetupHandler(t, host)
	host.statusErr = nil
	host.answer = maccalendar.AccessDenied
	w := doJSONRequest(t, h.MacAccess, http.MethodPost, "/api/calendar-ops/setup/mac-access", nil)
	if got := decodeSuccess[macAccessResponse](t, w); got.Access != "denied" {
		t.Fatalf("refused in the dialog: %+v", got)
	}

	host.set("", &maccalendar.UnavailableError{Err: errors.New("crashed")})
	host.path = "/x"
	w = doJSONRequest(t, h.MacAccess, http.MethodPost, "/api/calendar-ops/setup/mac-access", nil)
	if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"degraded"`) {
		t.Fatalf("helper crashed: %d %s, want 503 degraded", w.Code, w.Body.String())
	}
}

func TestMacPrivacySettings(t *testing.T) {
	h, _, _ := newMacSetupHandler(t, newMacHost(maccalendar.AccessDenied))
	var opened []string
	h.openURL = func(u string) error { opened = append(opened, u); return nil }

	h.goos = "linux"
	if w := doJSONRequest(t, h.MacPrivacySettings, http.MethodPost, "/api/calendar-ops/setup/mac-privacy-settings", nil); w.Code != http.StatusConflict {
		t.Fatalf("not a Mac: %d, want 409", w.Code)
	}

	h.goos = "darwin"
	t.Setenv("ORI_NO_DESKTOP_OPEN", "1")
	w := doJSONRequest(t, h.MacPrivacySettings, http.MethodPost, "/api/calendar-ops/setup/mac-privacy-settings", nil)
	if got := decodeSuccess[macPrivacySettingsResponse](t, w); got.Opened || len(opened) != 0 {
		t.Fatalf("sandboxed: %+v, opened %v; it must not open System Settings", got, opened)
	}

	t.Setenv("ORI_NO_DESKTOP_OPEN", "")
	w = doJSONRequest(t, h.MacPrivacySettings, http.MethodPost, "/api/calendar-ops/setup/mac-privacy-settings", nil)
	if got := decodeSuccess[macPrivacySettingsResponse](t, w); !got.Opened || len(opened) != 1 || opened[0] != macPrivacyCalendarsURL {
		t.Fatalf("on a Mac: %+v, opened %v", got, opened)
	}
}

func TestMacConnector_RepointingDropsTheOtherConnectorsMappingAndChoices(t *testing.T) {
	h, ws, _ := newMacSetupHandler(t, newMacHost(maccalendar.AccessAllowed))
	google := googleShapedMappingForTest()
	_ = ws.UpsertMCPBinding(agentworkspace.MCPBinding{
		ID: "b1", ServerName: "google-calendar", Enabled: true,
		CapabilityMappings: []agentworkspace.CapabilityMapping{google},
		AllowedTools:       calendar.ReadOnlyAllowedTools(google),
		Config:             calendar.WriteBindingSettings(nil, calendar.BindingSettings{SelectedCalendarIDs: []string{"primary"}, Validated: true, DisplayTimeZone: "Europe/London"}),
	})

	doJSONRequest(t, h.Connector, http.MethodPost, "/api/calendar-ops/setup/connector",
		map[string]any{"workspace_id": ws.ID, "preset_id": calendar.MacCalendarsPresetID})
	binding, _ := findCalendarBinding(ws)
	settings := calendar.ReadBindingSettings(binding.Config)
	mapping, _ := binding.FindCapabilityMapping(calendar.CapabilityKey)
	if binding.ID != "b1" || binding.ServerName != calendar.MacCalendarsServerName || mapping.Operations[calendar.OpListEvents].Tool != maccalendar.ToolListEvents {
		t.Fatalf("binding after switching to the Mac: %+v", binding)
	}
	if settings.Validated || len(settings.SelectedCalendarIDs) != 0 || len(binding.AllowedTools) != 0 {
		t.Fatalf("Google's test result, calendars and tools must not carry over: %+v tools=%v", settings, binding.AllowedTools)
	}
	if settings.DisplayTimeZone != "Europe/London" {
		t.Fatalf("the display time zone is the person's, not the connector's: %q", settings.DisplayTimeZone)
	}

	// And back: the Mac mapping does not stay on a Google binding.
	_ = ws.UpsertMCPBinding(*binding)
	repointBinding(binding, "google-calendar")
	if len(binding.CapabilityMappings) != 0 {
		t.Fatalf("the Mac mapping stayed on a Google binding: %+v", binding.CapabilityMappings)
	}
}

func TestSetupAdapter_SaysTheMacStatesInItsOwnWords(t *testing.T) {
	host := newMacHost(maccalendar.AccessNotAsked)
	h, ws, _ := newMacSetupHandler(t, host)
	doJSONRequest(t, h.Connector, http.MethodPost, "/api/calendar-ops/setup/connector",
		map[string]any{"workspace_id": ws.ID, "preset_id": calendar.MacCalendarsPresetID})
	adapter := NewSetupAdapter(h, h.folders)
	step := func(kind string) setupwizard.StepRequest {
		return setupwizard.StepRequest{WorkspaceID: ws.ID, Step: agentworkspace.SetupWizardStep{ID: kind, Kind: kind}}
	}
	cases := []struct {
		access   maccalendar.Access
		err      error
		contains string
		blocked  bool
	}{
		{access: maccalendar.AccessNotAsked, contains: "permission to read the calendars on this Mac"},
		{access: maccalendar.AccessDenied, contains: "Privacy & Security › Calendars"},
		{access: maccalendar.AccessRestricted, contains: "does not allow", blocked: true},
		{err: errors.New("crashed"), contains: "temporarily unavailable", blocked: true},
	}
	for _, tc := range cases {
		host.set(tc.access, tc.err)
		got, err := adapter.Evaluate(context.Background(), step(agentworkspace.SetupStepKindCapabilityConnect))
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(got.Summary, tc.contains) || got.Blocked != tc.blocked || got.Ready {
			t.Errorf("%s/%v: %+v, want %q blocked=%v", tc.access, tc.err, got, tc.contains, tc.blocked)
		}
		if strings.Contains(strings.ToLower(got.Summary), "sign") {
			t.Errorf("%s: no sign-in wording for this connector: %q", tc.access, got.Summary)
		}
	}
	host.set(maccalendar.AccessAllowed, nil)
	if got, _ := adapter.Evaluate(context.Background(), step(agentworkspace.SetupStepKindCapabilityConnect)); !got.Ready {
		t.Fatalf("allowed: connect step %+v, want ready", got)
	}
}

// --- end to end through the helper's own tools -------------------------------

// stubMacStore is a made-up Mac: two accounts, a repeating meeting, an
// all-day event, a calendar with no name, and text that needs sanitising.
type stubMacStore struct{ access maccalendar.Access }

func (s stubMacStore) Access() maccalendar.Status              { return maccalendar.Status{Access: s.access} }
func (s stubMacStore) RequestFullAccess(context.Context) error { return nil }
func (s stubMacStore) Calendars() ([]maccalendar.RawCalendar, error) {
	return []maccalendar.RawCalendar{
		{ID: "home", Title: "Home", AccountName: "iCloud", Color: "#3478F6"},
		{ID: "bdays", Title: "Birthdays", AccountName: "iCloud", Birthdays: true},
		{ID: "work", Title: "Meetings\x07", AccountName: "Work", Color: "#FF9500"},
		{ID: "holidays", Title: "Holidays", AccountName: "Work", Subscribed: true},
		{ID: "untitled", Title: "", AccountName: "Work"},
	}, nil
}

func (s stubMacStore) Events(start, end time.Time, calendarIDs []string) ([]maccalendar.RawEvent, error) {
	day := time.Date(2026, 12, 7, 0, 0, 0, 0, time.UTC)
	all := []maccalendar.RawEvent{
		{Identifier: "standup", CalendarID: "work", Title: "Standup\x1b[31m", Start: day.Add(9 * time.Hour), End: day.Add(9*time.Hour + 15*time.Minute), OccurrenceDate: day.Add(9 * time.Hour), Recurring: true},
		{Identifier: "standup", CalendarID: "work", Title: "Standup", Start: day.Add(33 * time.Hour), End: day.Add(33*time.Hour + 15*time.Minute), OccurrenceDate: day.Add(33 * time.Hour), Recurring: true},
		{Identifier: "offsite", CalendarID: "home", Title: "Offsite", AllDay: true, Start: day, End: day.Add(24*time.Hour - time.Second)},
	}
	if len(calendarIDs) == 0 {
		return all, nil
	}
	var out []maccalendar.RawEvent
	for _, e := range all {
		if slices.Contains(calendarIDs, e.CalendarID) {
			out = append(out, e)
		}
	}
	return out, nil
}

func (s stubMacStore) Event(string) (maccalendar.RawEvent, bool, error) {
	return maccalendar.RawEvent{}, false, nil
}

// helperToolCaller serves the helper's MCP server in memory and calls it the
// way the gateway does, through decodeToolResult.
func helperToolCaller(t *testing.T, store maccalendar.Store) calendar.ToolCaller {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	serverTransport, clientTransport := sdkmcp.NewInMemoryTransports()
	server := maccalendar.NewMCPServer(maccalendar.NewService(store, time.UTC), "test")
	if _, err := server.Connect(ctx, serverTransport, nil); err != nil {
		t.Fatal(err)
	}
	session, err := sdkmcp.NewClient(&sdkmcp.Implementation{Name: "ori", Version: "test"}, nil).Connect(ctx, clientTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = session.Close() })
	return func(ctx context.Context, tool string, args map[string]any) (any, error) {
		res, err := session.CallTool(ctx, &sdkmcp.CallToolParams{Name: tool, Arguments: args})
		if err != nil {
			return nil, err
		}
		return decodeToolResult(res)
	}
}

func TestMacConnector_EndToEndThroughTheHelpersTools(t *testing.T) {
	restore := nowUTC
	nowUTC = func() time.Time { return time.Date(2026, 12, 7, 6, 0, 0, 0, time.UTC) }
	t.Cleanup(func() { nowUTC = restore })

	host := newMacHost(maccalendar.AccessAllowed)
	h, ws, _ := newMacSetupHandler(t, host)
	h.WithToolCallerFactory(func(string) calendar.ToolCaller {
		return helperToolCaller(t, stubMacStore{access: maccalendar.AccessAllowed})
	})
	doJSONRequest(t, h.Connector, http.MethodPost, "/api/calendar-ops/setup/connector",
		map[string]any{"workspace_id": ws.ID, "preset_id": calendar.MacCalendarsPresetID})

	// The connection test runs with Ori's own mapping, whatever is sent.
	w := doJSONRequest(t, h.Validate, http.MethodPost, "/api/calendar-ops/setup/validate",
		map[string]any{"workspace_id": ws.ID, "mapping": map[string]any{"capability": "calendar"}})
	val := decodeSuccess[validateResponse](t, w)
	if !val.MappingValid || !val.AllSucceeded {
		t.Fatalf("validate: %+v", val)
	}
	byID := map[string]calendar.Calendar{}
	for _, c := range val.Calendars {
		byID[c.ID] = c
	}
	if byID["home"].AccountName != "iCloud" || byID["work"].AccountName != "Work" || byID["home"].Color != "#3478F6" {
		t.Fatalf("calendars must carry account names and colours: %+v", val.Calendars)
	}
	if !byID["bdays"].Birthdays || !byID["holidays"].Subscribed || byID["home"].Birthdays {
		t.Fatalf("subscribed and birthdays markers: %+v", val.Calendars)
	}
	if byID["work"].Name != "Meetings" {
		t.Fatalf("a calendar name passes through the sanitising: %q", byID["work"].Name)
	}
	if c, ok := byID["untitled"]; !ok || c.Name != "" {
		t.Fatalf("a calendar with no name is still listed: %+v", val.Calendars)
	}

	w = doJSONRequest(t, h.Save, http.MethodPost, "/api/calendar-ops/setup/save", map[string]any{
		"workspace_id": ws.ID, "mapping": map[string]any{}, "selected_calendar_ids": []string{"work", "home"}, "display_time_zone": "UTC",
	})
	if w.Code != http.StatusOK {
		t.Fatalf("save: %d %s", w.Code, w.Body.String())
	}
	saved := decodeSuccess[setupStateResponse](t, w)
	if saved.State != calendar.SetupReady {
		t.Fatalf("after save: %s", saved.State)
	}
	if got := strings.Join(saved.Binding.AllowedTools, ","); got != "get_event,list_calendars,list_events" {
		t.Fatalf("agents get the read tools only: %s", got)
	}

	w = doJSONRequest(t, h.Events, http.MethodGet,
		"/api/calendar-ops/events?workspace_id="+ws.ID+"&start=2026-12-07T00:00:00Z&end=2026-12-09T00:00:00Z", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("events: %d %s", w.Code, w.Body.String())
	}
	events := decodeSuccess[eventsResponse](t, w).Events
	ids := map[string]calendar.Event{}
	for _, e := range events {
		if _, dup := ids[e.ID]; dup {
			t.Fatalf("event %q listed twice", e.ID)
		}
		ids[e.ID] = e
	}
	first, second := ids["standup#20261207T090000Z"], ids["standup#20261208T090000Z"]
	if first.ID == "" || second.ID == "" || len(events) != 3 {
		t.Fatalf("each occurrence of the repeating meeting once: %+v", events)
	}
	if first.Title != "Standup[31m" || !first.Recurring {
		t.Fatalf("titles pass through the sanitising: %q", first.Title)
	}
	offsite := ids["offsite"]
	if !offsite.AllDay || offsite.StartTime != "2026-12-07T00:00:00Z" || offsite.EndTime != "2026-12-08T00:00:00Z" {
		t.Fatalf("all-day event: %+v", offsite)
	}

	// Today and the Daily Brief read the same connection.
	h.lister = &fakeWorkspaceLister{workspaces: []session.Workspace{
		{ID: ws.ID, Name: ws.Name, OwnerUserID: "local", Status: session.WorkspaceStatusActive},
	}}
	agenda, err := h.TodayAgenda(context.Background(), "local", "UTC", 10)
	if err != nil {
		t.Fatalf("TodayAgenda: %v", err)
	}
	if agenda.State != TodayAgendaReady || agenda.Total != 2 {
		t.Fatalf("today: %+v", agenda)
	}
}

// FR19: a failed read is "temporarily unavailable" with a retry, never an
// empty day.
func TestEvents_EveryCalendarFailingIsUnavailableNotAnEmptyDay(t *testing.T) {
	h, ws, rec := newMutableGatewayHandler(t, "local")
	binding, _ := findCalendarBinding(ws)
	settings := calendar.ReadBindingSettings(binding.Config)
	settings.SelectedCalendarIDs = []string{"a", "b"}
	binding.Config = calendar.WriteBindingSettings(binding.Config, settings)
	_ = ws.UpsertMCPBinding(*binding)
	rec.resultFn = func(string, map[string]any) (any, error) { return nil, errConnectorBoom }

	w := doJSONRequest(t, h.Events, http.MethodGet,
		"/api/calendar-ops/events?workspace_id=ws-cal&start=2026-07-20T00:00:00Z&end=2026-07-21T00:00:00Z", nil)
	if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"code":"degraded"`) {
		t.Fatalf("status %d %s, want 503 degraded", w.Code, w.Body.String())
	}
}

func TestPortalSummary_EveryCalendarFailingIsDegradedNotAnEmptyDay(t *testing.T) {
	h, _, rec := newPortalTestHandler(t, "local")
	rec.resultFn = func(string, map[string]any) (any, error) { return nil, errConnectorBoom }
	w := doJSONRequest(t, h.PortalSummary, http.MethodGet, "/api/calendar-ops/home-portal-summary", nil)
	resp := decodeSuccess[portalSummaryResponse](t, w)
	if resp.State != calendar.SetupDegraded || !resp.DataGap || resp.NextMeeting != nil {
		t.Fatalf("summary %+v, want degraded with a data gap", resp)
	}
}

// A helper that cannot be started (missing, or crashing at once) makes the
// read fail, so the page says unavailable; nothing reads as an empty day.
func TestMacToolCaller_AHelperThatCannotStartIsUnavailable(t *testing.T) {
	host := newMacHost(maccalendar.AccessAllowed)
	h, ws, _ := newMacSetupHandler(t, host)
	h.registry.SetBuiltinCommand(maccalendar.BuiltinCommand, func() (string, []string, error) {
		return "", nil, &maccalendar.UnavailableError{Reason: maccalendar.ReasonHelperMissing}
	})
	doJSONRequest(t, h.Connector, http.MethodPost, "/api/calendar-ops/setup/connector",
		map[string]any{"workspace_id": ws.ID, "preset_id": calendar.MacCalendarsPresetID})
	binding, _ := findCalendarBinding(ws)
	binding.Config = calendar.WriteBindingSettings(binding.Config, calendar.BindingSettings{SelectedCalendarIDs: []string{"work"}, Validated: true})
	_ = ws.UpsertMCPBinding(*binding)

	_, err := h.toolCallerFor(calendar.MacCalendarsServerName)(context.Background(), maccalendar.ToolListCalendars, nil)
	if err == nil || !strings.Contains(err.Error(), "temporarily unavailable") {
		t.Fatalf("err=%v", err)
	}
	w := doJSONRequest(t, h.Events, http.MethodGet,
		"/api/calendar-ops/events?workspace_id="+ws.ID+"&start=2026-12-07T00:00:00Z&end=2026-12-08T00:00:00Z", nil)
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("events: %d %s, want 503", w.Code, w.Body.String())
	}
}
