package workspacesurfacehttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacedashboard"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

const pluginDashboardKey = "plugin:dashboard-demo:dashboard:main"

// registerPluginDashboard adds a plugin owner whose only surface is a
// dashboard, the shape the plugin lifecycle registers for a top-level
// `dashboard` declaration, and attaches it to the fixture's own workspace.
func registerPluginDashboard(t *testing.T, fixture *prototypeHTTPFixture, attachments attachmentSet) string {
	t.Helper()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "dashboard"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "dashboard", "index.html"), []byte("<!doctype html><title>Releases</title>"), 0o600); err != nil {
		t.Fatal(err)
	}
	surface := workspacesurface.Surface{
		ID: "main", Label: "Releases", Description: "A page added by the dashboard-demo plugin.",
		Icon: workspacesurface.Icon{Kind: "host", Value: "grid"}, Placement: workspacesurface.PlacementWorkspaceView,
		Modal:   workspacesurface.Modal{Width: 1200, Height: 800},
		Polling: workspacesurface.Polling{MapSeconds: 60, OpenSeconds: 60},
	}
	err := fixture.registry.RegisterTrusted(workspacesurface.Registration{
		Owner: workspacesurface.Owner{
			Kind: workspacesurface.OwnerPlugin, ID: "dashboard-demo", Version: "0.1.0",
			Generation: 4, ProtocolMin: 1, ProtocolMax: 1,
		},
		Capabilities: []workspacesurface.Capability{{
			ID: "dashboard", Version: 1, Display: workspacesurface.Display{Name: "Releases"},
			Surfaces: []workspacesurface.Surface{surface},
		}},
		Bindings: []workspacesurface.Binding{{
			CapabilityID: "dashboard", SurfaceID: "main", AssetRoot: root, AssetVersion: "plugin-v1",
			EntryAsset: "dashboard/index.html", Operations: map[string]workspacesurface.Operation{},
			Runtime: fixture.runtime,
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	attachments.values[fixture.workspaceID+"\x00"+pluginDashboardKey] = true
	return root
}

func pluginDashboardFixture(t *testing.T) *prototypeHTTPFixture {
	t.Helper()
	fixture := newPrototypeHTTPFixture(t)
	attachments := attachmentSet{values: map[string]bool{fixture.workspaceID + "\x00" + fixture.surface.Key: true}}
	fixture.handler.attachments = attachments
	registerPluginDashboard(t, fixture, attachments)
	dashboardRoot := t.TempDir()
	writeDashboardEntry(t, dashboardRoot, "<!doctype html><title>Mine</title>")
	fixture.handler.SetDashboardSource(stubDashboardSource{
		byWorkspace: map[string]workspacesurface.Binding{
			fixture.workspaceID: dashboardBinding(t, dashboardRoot, fixture.runtime),
		},
	})
	return fixture
}

func catalogEntry(catalog catalogResponse, key string) *catalogSurface {
	for i := range catalog.Surfaces {
		if catalog.Surfaces[i].Key == key {
			return &catalog.Surfaces[i]
		}
	}
	return nil
}

// A plugin dashboard is listed beside the user's own, says who owns it, and is
// listed only where it is attached.
func TestPluginDashboardIsListedBesideTheUserDashboard(t *testing.T) {
	fixture := pluginDashboardFixture(t)
	catalog := fixture.catalogFor(t, fixture.workspaceID)
	plugin := catalogEntry(catalog, pluginDashboardKey)
	user := catalogEntry(catalog, stubDashboardKey)
	if plugin == nil || user == nil {
		t.Fatalf("catalog = %+v", catalog.Surfaces)
	}
	if plugin.Placement != workspacesurface.PlacementWorkspaceView || plugin.Plugin.Kind != "plugin" ||
		plugin.Plugin.ID != "dashboard-demo" || plugin.Label != "Releases" || !plugin.Available {
		t.Fatalf("plugin dashboard entry = %+v", *plugin)
	}
	if user.Plugin.Kind != "user" {
		t.Fatalf("user dashboard owner kind = %q", user.Plugin.Kind)
	}

	if entry := catalogEntry(fixture.catalogFor(t, "workspace-unattached"), pluginDashboardKey); entry != nil {
		t.Fatalf("an unattached workspace listed the plugin dashboard: %+v", *entry)
	}
	otherPath := "/api/workspaces/workspace-unattached/surfaces/" + url.PathEscape(pluginDashboardKey) + "/sessions"
	if recorder := fixture.serve(http.MethodPost, otherPath, ""); recorder.Code != http.StatusNotFound {
		t.Fatalf("opened a plugin dashboard where it is not attached: %d", recorder.Code)
	}
}

func openFrame(t *testing.T, fixture *prototypeHTTPFixture, key string) (openSessionResponse, *http.Response) {
	t.Helper()
	path := "/api/workspaces/" + fixture.workspaceID + "/surfaces/" + url.PathEscape(key) + "/sessions"
	recorder := fixture.serve(http.MethodPost, path, "")
	if recorder.Code != http.StatusCreated {
		t.Fatalf("open %s = %d %s", key, recorder.Code, recorder.Body.String())
	}
	var session openSessionResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &session); err != nil {
		t.Fatal(err)
	}
	frame := fixture.serve(http.MethodGet, session.FrameURL, "")
	return session, frame.Result()
}

// PRD 8: a plugin dashboard loads in the same frame, with the same policy, as a
// user dashboard. Only the per-session asset prefix differs.
func TestPluginDashboardGetsTheUserDashboardFramePolicy(t *testing.T) {
	fixture := pluginDashboardFixture(t)
	normalized := func(session openSessionResponse, response *http.Response) string {
		if response.StatusCode != http.StatusOK {
			t.Fatalf("frame asset = %d", response.StatusCode)
		}
		prefix := session.FrameURL[:strings.LastIndex(session.FrameURL, "/")]
		if strings.Count(prefix, "/") > 5 {
			// Strip the entry file's own folder, leaving the asset-version root.
			prefix = prefix[:strings.LastIndex(prefix, "/")]
		}
		return strings.ReplaceAll(response.Header.Get("Content-Security-Policy"), prefix, "<frame>")
	}
	userSession, userFrame := openFrame(t, fixture, stubDashboardKey)
	pluginSession, pluginFrame := openFrame(t, fixture, pluginDashboardKey)
	userPolicy, pluginPolicy := normalized(userSession, userFrame), normalized(pluginSession, pluginFrame)
	if userPolicy != pluginPolicy {
		t.Fatalf("frame policies differ:\nuser:   %s\nplugin: %s", userPolicy, pluginPolicy)
	}
	if !strings.Contains(pluginPolicy, "connect-src 'none'") {
		t.Fatalf("plugin dashboard policy can reach the network: %s", pluginPolicy)
	}
	for _, header := range []string{"X-Content-Type-Options", "Referrer-Policy", "Access-Control-Allow-Origin", "Cache-Control"} {
		if userFrame.Header.Get(header) != pluginFrame.Header.Get(header) {
			t.Fatalf("%s differs: user %q plugin %q", header, userFrame.Header.Get(header), pluginFrame.Header.Get(header))
		}
	}
}

// dashboardDataRuntime stands in for Ori's dashboard runtime and a plugin
// service behind one dashboard binding.
type dashboardDataRuntime struct{ calls []string }

func (r *dashboardDataRuntime) Status(context.Context, workspacesurface.WorkspaceContext) (workspacesurface.StationStatus, error) {
	return workspacesurface.StationStatus{State: workspacesurface.StationReady, Value: "Ready"}, nil
}

func (r *dashboardDataRuntime) Invoke(_ context.Context, invocation workspacesurface.Invocation) (workspacesurface.Result, error) {
	r.calls = append(r.calls, invocation.Workspace.WorkspaceID+"/"+invocation.Operation)
	switch invocation.Operation {
	case workspacedashboard.OpHomeProjectsList:
		return workspacesurface.Result{}, &workspacesurface.OperationRefusal{Code: workspacedashboard.CodeNotAHome, Message: "This data is only available on a Home."}
	case "setting.validate":
		return workspacesurface.Result{Output: json.RawMessage(`{"accepted":true}`)}, nil
	default:
		return workspacesurface.Result{Output: json.RawMessage(`{"tasks":[]}`)}, nil
	}
}

// readingDashboardFixture registers a plugin dashboard that declared tickets
// and Home projects, plus one confirmation-gated plugin operation.
func readingDashboardFixture(t *testing.T) (*prototypeHTTPFixture, *dashboardDataRuntime) {
	t.Helper()
	fixture := newPrototypeHTTPFixture(t)
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "index.html"), []byte("<!doctype html>"), 0o600); err != nil {
		t.Fatal(err)
	}
	groupIDs, operations := workspacedashboard.OperationsForGroups([]string{workspacedashboard.GroupTickets, workspacedashboard.GroupHomeProjects})
	operations["setting.validate"] = workspacesurface.Operation{
		ID:             "setting.validate",
		InputSchema:    json.RawMessage(`{"type":"object","properties":{"enabled":{"type":"boolean"}},"required":["enabled"],"additionalProperties":false}`),
		OutputSchema:   json.RawMessage(`{"type":"object","properties":{"accepted":{"type":"boolean"}},"required":["accepted"],"additionalProperties":false}`),
		MaxOutputBytes: 4096, Timeout: workspacesurface.TimeoutFast, Policy: workspacesurface.PolicyConfirmationRequired,
	}
	runtime := &dashboardDataRuntime{}
	surface := workspacesurface.Surface{
		ID: "main", Label: "Releases", Icon: workspacesurface.Icon{Kind: "host", Value: "grid"},
		Placement: workspacesurface.PlacementWorkspaceView, Modal: workspacesurface.Modal{Width: 1200, Height: 800},
		Polling:      workspacesurface.Polling{MapSeconds: 60, OpenSeconds: 60},
		OperationIDs: append(groupIDs, "setting.validate"), ConfirmationEnabled: true,
	}
	err := fixture.registry.RegisterTrusted(workspacesurface.Registration{
		Owner: workspacesurface.Owner{Kind: workspacesurface.OwnerPlugin, ID: "dashboard-demo", Version: "0.1.0", Generation: 4, ProtocolMin: 1, ProtocolMax: 1},
		Capabilities: []workspacesurface.Capability{{
			ID: "dashboard", Version: 1, Display: workspacesurface.Display{Name: "Releases"},
			Surfaces: []workspacesurface.Surface{surface},
		}},
		Bindings: []workspacesurface.Binding{{
			CapabilityID: "dashboard", SurfaceID: "main", AssetRoot: root, AssetVersion: "plugin-v1",
			EntryAsset: "index.html", Operations: operations, Runtime: runtime,
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	fixture.handler.attachments = attachmentSet{values: map[string]bool{fixture.workspaceID + "\x00" + pluginDashboardKey: true}}
	return fixture, runtime
}

func invokeDashboard(fixture *prototypeHTTPFixture, session, operation, input string) (int, errorResponse, string) {
	body := `{"session":"` + session + `","operation_id":"` + operation + `","input":` + input + `}`
	recorder := fixture.serve(http.MethodPost, "/api/workspace-surfaces/operations", body)
	var refusal errorResponse
	_ = json.Unmarshal(recorder.Body.Bytes(), &refusal)
	return recorder.Code, refusal, recorder.Body.String()
}

// PRD 10-11: the page gets the groups it declared, for its own workspace, and
// a request for any other group is refused with a fixed code and no data.
func TestPluginDashboardReadsOnlyItsDeclaredGroups(t *testing.T) {
	fixture, runtime := readingDashboardFixture(t)
	session, _ := openFrame(t, fixture, pluginDashboardKey)

	if code, _, body := invokeDashboard(fixture, session.Session, workspacedashboard.OpTasksList, `{}`); code != http.StatusOK {
		t.Fatalf("declared tickets read = %d %s", code, body)
	}
	for _, undeclared := range []string{workspacedashboard.OpNotesList, workspacedashboard.OpFilesList, workspacedashboard.OpHomeSheetRows} {
		code, refusal, body := invokeDashboard(fixture, session.Session, undeclared, `{}`)
		if code != http.StatusForbidden || refusal.Code != CodeDataGroupNotDeclared || strings.Contains(body, "output") {
			t.Fatalf("undeclared %s = %d %s", undeclared, code, body)
		}
	}
	if code, refusal, _ := invokeDashboard(fixture, session.Session, "made.up", `{}`); code != http.StatusNotFound || refusal.Code != "operation_unknown" {
		t.Fatalf("unknown operation = %d %+v", code, refusal)
	}
	// The workspace is the session's; the page cannot name another one.
	if code, refusal, _ := invokeDashboard(fixture, session.Session, workspacedashboard.OpTasksList, `{"workspace_id":"workspace-foreign"}`); code != http.StatusBadRequest || refusal.Code != "input_invalid" {
		t.Fatalf("workspace in input = %d %+v", code, refusal)
	}
	if !slices.Equal(runtime.calls, []string{fixture.workspaceID + "/" + workspacedashboard.OpTasksList}) {
		t.Fatalf("runtime saw %v", runtime.calls)
	}
}

// A Home read on a workspace that is not a Home keeps its fixed code.
func TestPluginDashboardHomeReadOffAHomeIsNotAHome(t *testing.T) {
	fixture, _ := readingDashboardFixture(t)
	session, _ := openFrame(t, fixture, pluginDashboardKey)
	code, refusal, body := invokeDashboard(fixture, session.Session, workspacedashboard.OpHomeProjectsList, `{}`)
	if code != http.StatusConflict || refusal.Code != workspacedashboard.CodeNotAHome || strings.Contains(body, "output") {
		t.Fatalf("Home read off a Home = %d %s", code, body)
	}
}

// A page that did not declare a screen of Ori's own cannot ask for it: the ask
// is refused with its own fixed code before anything is looked up, so an
// author can tell "you did not declare this" from "there is no such operation".
func TestPluginDashboardCannotAskForAnUndeclaredScreen(t *testing.T) {
	fixture, runtime := readingDashboardFixture(t)
	session, _ := openFrame(t, fixture, pluginDashboardKey)
	code, refusal, body := invokeDashboard(fixture, session.Session, workspacedashboard.OpHomeProjectShow, `{"id":"song-1"}`)
	if code != http.StatusForbidden || refusal.Code != CodeScreenNotDeclared || strings.Contains(body, "output") {
		t.Fatalf("undeclared screen = %d %s", code, body)
	}
	// Ori's own list is a screen like the other.
	code, refusal, body = invokeDashboard(fixture, session.Session, workspacedashboard.OpHomeProjectListShow, `{}`)
	if code != http.StatusForbidden || refusal.Code != CodeScreenNotDeclared || strings.Contains(body, "output") {
		t.Fatalf("undeclared list screen = %d %s", code, body)
	}
	if len(runtime.calls) != 0 {
		t.Fatalf("an undeclared screen reached the runtime: %v", runtime.calls)
	}
}

// The catalog marks the one page that stands in for Ori's own project-list
// button: a plugin dashboard that declared the list screen, on a Home whose
// provider is that plugin. Another plugin's page on the Home, the same page
// off a Home, and the owner's own dashboard are not marked, so no plugin can
// take the button away from a Home that is not its own. The workspace page is
// marked from the same rule without asking any surface for its status.
func TestCatalogMarksThePageThatStandsInForTheProjectList(t *testing.T) {
	fixture := pluginDashboardFixture(t)
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "index.html"), []byte("<!doctype html>"), 0o600); err != nil {
		t.Fatal(err)
	}
	const owner = "songs-demo"
	screenIDs, operations := workspacedashboard.OperationsForScreens([]string{workspacedashboard.ScreenHomeProjectList, workspacedashboard.ScreenHomeProject})
	groupIDs, groupOperations := workspacedashboard.OperationsForGroups([]string{workspacedashboard.GroupHomeProjects})
	for id, operation := range groupOperations {
		operations[id] = operation
	}
	surface := workspacesurface.Surface{
		ID: "main", Label: "Songs", Icon: workspacesurface.Icon{Kind: "host", Value: "grid"},
		Placement: workspacesurface.PlacementWorkspaceView, Modal: workspacesurface.Modal{Width: 1200, Height: 800},
		Polling:      workspacesurface.Polling{MapSeconds: 60, OpenSeconds: 60},
		OperationIDs: append(groupIDs, screenIDs...),
	}
	err := fixture.registry.RegisterTrusted(workspacesurface.Registration{
		Owner: workspacesurface.Owner{Kind: workspacesurface.OwnerPlugin, ID: owner, Version: "0.1.0", Generation: 1, ProtocolMin: 1, ProtocolMax: 1},
		Capabilities: []workspacesurface.Capability{{
			ID: "dashboard", Version: 1, Display: workspacesurface.Display{Name: "Songs"},
			Surfaces: []workspacesurface.Surface{surface},
		}},
		Bindings: []workspacesurface.Binding{{
			CapabilityID: "dashboard", SurfaceID: "main", AssetRoot: root, AssetVersion: "plugin-v1",
			EntryAsset: "index.html", Operations: operations, Runtime: &dashboardDataRuntime{},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	songsKey := "plugin:" + owner + ":dashboard:main"
	attached := fixture.handler.attachments.(attachmentSet)
	attached.values[fixture.workspaceID+"\x00"+songsKey] = true

	ws, err := fixture.handler.workspaces.Get(fixture.workspaceID)
	if err != nil || ws == nil {
		t.Fatalf("fixture workspace: %v", err)
	}
	marked := func() bool {
		t.Helper()
		songs := catalogEntry(fixture.catalogFor(t, fixture.workspaceID), songsKey)
		if songs == nil || !songs.Available {
			t.Fatalf("the page with the list screen is not listed: %+v", songs)
		}
		return songs.ProjectListEntry
	}
	onPage := func() bool { return fixture.handler.HasProjectListEntry(context.Background(), ws) }

	// Not a Home: the page is listed, and nothing stands in for a button.
	if marked() || onPage() {
		t.Fatal("a page stands in for the list on a workspace that is not a Home")
	}

	// A Home some other plugin declared: this page is a guest there.
	ws.SetAssistantProgramState(&workspace.AssistantProgramState{Key: workspace.AssistantProgramKey{PluginID: "another-home"}})
	if marked() || onPage() {
		t.Fatal("a guest plugin's page took the Home's button")
	}

	// The Home's own plugin: its page stands in, named whatever its case.
	ws.SetAssistantProgramState(&workspace.AssistantProgramState{Key: workspace.AssistantProgramKey{PluginID: "Songs-Demo"}})
	if !marked() || !onPage() {
		t.Fatal("the Home plugin's page does not stand in for the list")
	}
	catalog := fixture.catalogFor(t, fixture.workspaceID)
	for _, key := range []string{pluginDashboardKey, stubDashboardKey} {
		entry := catalogEntry(catalog, key)
		if entry == nil || entry.ProjectListEntry {
			t.Fatalf("%s stands in for a list it never declared: %+v", key, entry)
		}
		encoded, err := json.Marshal(entry)
		if err != nil || strings.Contains(string(encoded), `"project_list_entry"`) {
			t.Fatalf("%s sends the mark: %s, %v", key, encoded, err)
		}
	}

	// A provider recorded by a reviewed conversion wins over the key.
	ws.SetAssistantProgramState(&workspace.AssistantProgramState{
		Key:          workspace.AssistantProgramKey{PluginID: "another-home"},
		HomeProvider: &workspace.AssistantProgramHomeOwner{PluginID: owner},
	})
	if !marked() || !onPage() {
		t.Fatal("the Home provider's page does not stand in for the list")
	}

	// Detached from this workspace, the page marks nothing.
	delete(attached.values, fixture.workspaceID+"\x00"+songsKey)
	if onPage() {
		t.Fatal("a page that is not attached marks the workspace page")
	}

	// Only a plugin's own page counts: the same operation ids on any other
	// surface are not read as screens.
	other := workspacesurface.RegisteredSurface{
		Owner:   workspacesurface.Owner{Kind: workspacesurface.OwnerUser, ID: owner},
		Surface: workspacesurface.Surface{Placement: workspacesurface.PlacementWorkspaceView, OperationIDs: screenIDs},
	}
	if got := declaredScreens(other); got != nil || standsInForProjectList(ws, other) {
		t.Fatalf("a user dashboard was given screens: %v", got)
	}
}

// PRD 13: a page calling its plugin's own operation goes through Ori's
// confirmation step exactly as a pop-up screen does.
func TestPluginDashboardOperationsKeepTheConfirmationStep(t *testing.T) {
	fixture, runtime := readingDashboardFixture(t)
	session, _ := openFrame(t, fixture, pluginDashboardKey)
	code, refusal, _ := invokeDashboard(fixture, session.Session, "setting.validate", `{"enabled":true}`)
	if code != http.StatusConflict || refusal.Code != "confirmation_required" || refusal.ConfirmationID == "" {
		t.Fatalf("unconfirmed plugin operation = %d %+v", code, refusal)
	}
	if len(runtime.calls) != 0 {
		t.Fatalf("an unconfirmed operation ran: %v", runtime.calls)
	}
	body := `{"session":"` + session.Session + `","operation_id":"setting.validate","input":{"enabled":true},"confirmation_token":"forged"}`
	if recorder := fixture.serve(http.MethodPost, "/api/workspace-surfaces/operations", body); recorder.Code != http.StatusConflict {
		t.Fatalf("a forged confirmation = %d %s", recorder.Code, recorder.Body.String())
	}
}

// A user dashboard keeps its six reads and its old refusal: it declares
// nothing, and a Home read is simply not an operation it has.
func TestUserDashboardStillAnswersOperationUnknownForHomeReads(t *testing.T) {
	fixture := pluginDashboardFixture(t)
	session, _ := openFrame(t, fixture, stubDashboardKey)
	if code, refusal, _ := invokeDashboard(fixture, session.Session, workspacedashboard.OpHomeProjectsList, `{}`); code != http.StatusNotFound || refusal.Code != "operation_unknown" {
		t.Fatalf("user dashboard Home read = %d %+v", code, refusal)
	}
}

// PRD 16: disabling the plugin closes an open frame at once. The lifecycle
// invalidates the owner's sessions before it unregisters the owner.
func TestDisablingThePluginClosesItsOpenDashboard(t *testing.T) {
	fixture := pluginDashboardFixture(t)
	session, frame := openFrame(t, fixture, pluginDashboardKey)
	if frame.StatusCode != http.StatusOK {
		t.Fatalf("frame asset = %d", frame.StatusCode)
	}
	fixture.handler.InvalidateOwner("dashboard-demo", 4)
	if err := fixture.registry.UnregisterOwner(workspacesurface.OwnerPlugin, "dashboard-demo", 4); err != nil {
		t.Fatal(err)
	}
	if recorder := fixture.serve(http.MethodGet, session.FrameURL, ""); recorder.Code == http.StatusOK {
		t.Fatalf("a disabled plugin's frame still served: %d", recorder.Code)
	}
	body := `{"session":"` + session.Session + `","operation_id":"workspace.summary","input":{}}`
	if recorder := fixture.serve(http.MethodPost, "/api/workspace-surfaces/operations", body); recorder.Code != http.StatusNotFound {
		t.Fatalf("a disabled plugin's session still answered: %d %s", recorder.Code, recorder.Body.String())
	}
	if entry := catalogEntry(fixture.catalogFor(t, fixture.workspaceID), pluginDashboardKey); entry != nil {
		t.Fatalf("a disabled plugin's dashboard is still listed: %+v", *entry)
	}
	// The user's own dashboard is untouched.
	if entry := catalogEntry(fixture.catalogFor(t, fixture.workspaceID), stubDashboardKey); entry == nil || !entry.Available {
		t.Fatalf("the user dashboard changed when a plugin was disabled: %+v", entry)
	}
}
