package pluginhttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/plugin"
)

// dashboardBundle is a plugin with no background program whose only Ori
// contribution is a dashboard reading the given data groups.
func dashboardBundle(t *testing.T, version string, reads ...string) string {
	t.Helper()
	root := t.TempDir()
	writeDashboardBundle(t, root, version, reads...)
	return root
}

func writeDashboardBundle(t *testing.T, root, version string, reads ...string) {
	t.Helper()
	mustWrite(t, filepath.Join(root, ".claude-plugin", "plugin.json"), `{"name":"dashboard-demo","version":"`+version+`"}`)
	readsJSON, _ := json.Marshal(reads)
	mustWrite(t, filepath.Join(root, ".ori-plugin", "plugin.json"), `{
  "schema_version": 1, "name": "dashboard-demo", "version": "`+version+`",
  "protocol": {"min": 1, "max": 1},
  "requires_host_features": ["plugin_dashboard_v1"],
  "dashboard": {"label": "Releases", "entry_asset": "dashboard/index.html", "reads": `+string(readsJSON)+`}
}`)
	mustWrite(t, filepath.Join(root, "dashboard", "index.html"), "<!doctype html><title>Releases</title>")
}

type previewResponse struct {
	Trust   plugin.TrustReport `json:"trust"`
	Changed bool               `json:"changed"`
}

func decodePreview(t *testing.T, rr *httptest.ResponseRecorder) previewResponse {
	t.Helper()
	if rr.Code != http.StatusOK {
		t.Fatalf("preview = %d %s", rr.Code, rr.Body.String())
	}
	var preview previewResponse
	if err := json.Unmarshal(rr.Body.Bytes(), &preview); err != nil {
		t.Fatal(err)
	}
	return preview
}

func post(h http.HandlerFunc, path, body string) *httptest.ResponseRecorder {
	rr := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	request.SetPathValue("name", "dashboard-demo")
	h(rr, request)
	return rr
}

func readLabels(disclosure *plugin.DashboardDisclosure) []string {
	if disclosure == nil {
		return nil
	}
	labels := []string{}
	for _, group := range disclosure.Reads {
		labels = append(labels, group.Label)
	}
	return labels
}

// PRD 14: the install prompt says the plugin adds a full-page tab, names it,
// and lists each data group in plain words. The details page reads the same.
func TestInstallPromptAndDetailsListTheDashboardAndItsReads(t *testing.T) {
	h := testHandler(t)
	source := dashboardBundle(t, "0.1.0", "home.projects", "workspace.tickets")
	preview := decodePreview(t, postInstall(t, h, source, false))
	dashboard := preview.Trust.Dashboard
	if dashboard == nil || dashboard.Label != "Releases" || strings.Join(readLabels(dashboard), ",") != "Projects,Tickets" {
		t.Fatalf("install prompt dashboard = %+v", dashboard)
	}
	for _, group := range dashboard.Reads {
		if group.Detail == "" {
			t.Fatalf("data group %q has no plain words", group.ID)
		}
	}
	if preview.Trust.Fingerprint == "" || preview.Trust.Version != "0.1.0" {
		t.Fatalf("preview does not identify its candidate: %+v", preview.Trust)
	}

	body := `{"source":"` + source + `","confirm":true,"fingerprint":"` + preview.Trust.Fingerprint + `"}`
	if rr := post(h.InstallHandler, "/api/plugins/install", body); rr.Code != http.StatusOK {
		t.Fatalf("reviewed install = %d %s", rr.Code, rr.Body.String())
	}
	var listed struct {
		Plugins []listedPlugin `json:"plugins"`
	}
	if err := json.Unmarshal([]byte(listBody(t, h)), &listed); err != nil {
		t.Fatal(err)
	}
	if len(listed.Plugins) != 1 || strings.Join(readLabels(listed.Plugins[0].Dashboard), ",") != "Projects,Tickets" ||
		listed.Plugins[0].Dashboard.Label != "Releases" || listed.Plugins[0].Name != "dashboard-demo" {
		t.Fatalf("details list = %s", listBody(t, h))
	}
}

// PRD 40: Ori installs exactly the candidate the user reviewed. A source that
// changes between the preview and the confirm is refused and nothing installs.
func TestInstallRefusesACandidateThatChangedSinceTheReview(t *testing.T) {
	h := testHandler(t)
	source := dashboardBundle(t, "0.1.0", "workspace.tickets")
	preview := decodePreview(t, postInstall(t, h, source, false))

	writeDashboardBundle(t, source, "0.1.0", "workspace.tickets", "workspace.files")
	body := `{"source":"` + source + `","confirm":true,"fingerprint":"` + preview.Trust.Fingerprint + `"}`
	rr := post(h.InstallHandler, "/api/plugins/install", body)
	if rr.Code != http.StatusConflict || !strings.Contains(rr.Body.String(), ChangedSinceReviewCode) {
		t.Fatalf("changed candidate = %d %s", rr.Code, rr.Body.String())
	}
	if strings.Contains(listBody(t, h), "dashboard-demo") {
		t.Fatal("a candidate that changed since the review was installed")
	}
}

// PRD 39: an update that adds a data group asks again, and until the user
// accepts the changed list the installed record — which is what the broker
// binds — keeps only the groups that were approved.
func TestUpdateAddingADataGroupAsksAgainBeforeItWorks(t *testing.T) {
	h := testHandler(t)
	source := dashboardBundle(t, "0.1.0", "workspace.tickets")
	if rr := postInstall(t, h, source, true); rr.Code != http.StatusOK {
		t.Fatalf("install = %d %s", rr.Code, rr.Body.String())
	}
	writeDashboardBundle(t, source, "0.2.0", "workspace.tickets", "home.projects")

	preview := decodePreview(t, post(h.UpdateHandler, "/api/plugins/dashboard-demo/update", `{"confirm":false}`))
	if !preview.Changed || strings.Join(readLabels(preview.Trust.Dashboard), ",") != "Tickets,Projects" {
		t.Fatalf("update review = changed %v, dashboard %+v", preview.Changed, preview.Trust.Dashboard)
	}
	if reads := installedPlugin(t, h, "dashboard-demo").WorkspaceSurfaces.Dashboard.Reads; strings.Join(reads, ",") != "workspace.tickets" {
		t.Fatalf("the new group took effect before it was accepted: %v", reads)
	}

	// The source moves on again after the review: refused, still unchanged.
	writeDashboardBundle(t, source, "0.2.0", "workspace.tickets", "home.projects", "workspace.notes")
	stale := `{"confirm":true,"fingerprint":"` + preview.Trust.Fingerprint + `"}`
	if rr := post(h.UpdateHandler, "/api/plugins/dashboard-demo/update", stale); rr.Code != http.StatusConflict || !strings.Contains(rr.Body.String(), ChangedSinceReviewCode) {
		t.Fatalf("stale update confirm = %d %s", rr.Code, rr.Body.String())
	}
	if installed := installedPlugin(t, h, "dashboard-demo"); installed.Version != "0.1.0" {
		t.Fatalf("a refused update changed the install: %+v", installed)
	}

	// Reviewing the current candidate and accepting it applies exactly that list.
	current := decodePreview(t, post(h.UpdateHandler, "/api/plugins/dashboard-demo/update", `{"confirm":false}`))
	accept := `{"confirm":true,"fingerprint":"` + current.Trust.Fingerprint + `"}`
	if rr := post(h.UpdateHandler, "/api/plugins/dashboard-demo/update", accept); rr.Code != http.StatusOK {
		t.Fatalf("accepted update = %d %s", rr.Code, rr.Body.String())
	}
	if reads := installedPlugin(t, h, "dashboard-demo").WorkspaceSurfaces.Dashboard.Reads; strings.Join(reads, ",") != "workspace.tickets,home.projects,workspace.notes" {
		t.Fatalf("accepted reads = %v", reads)
	}
}
