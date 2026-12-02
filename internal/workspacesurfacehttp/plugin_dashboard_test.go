package workspacesurfacehttp

import (
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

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
