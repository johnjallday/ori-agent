package filejanitorhttp

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/filejanitor"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestFilingOffer_ObservesFilingWizardWithoutOpeningOrAdvancingIt(t *testing.T) {
	for _, adapter := range []string{"file_janitor", "downloads_janitor", "unrelated"} {
		t.Run(adapter, func(t *testing.T) {
			h, store, _, _ := setupReviewFixture(t)
			ws := store.workspaces["ws-1"]
			ws.SetTemplateProvenance(&workspace.TemplateProvenance{TemplateID: "test", SetupWizard: &workspace.SetupWizard{Version: 1, Steps: []workspace.SetupWizardStep{{ID: "folder", Kind: workspace.SetupStepKindDirectory, Adapter: adapter}}}})
			rec, body := serve(t, h, http.MethodGet, "/api/workspaces/ws-1/file-janitor/workspace-offer", "")
			if rec.Code != http.StatusOK {
				t.Fatal(rec.Body)
			}
			offer := body["offer"].(map[string]any)
			if (offer["wizard"] == true) != (adapter != "unrelated") || ws.GetSetupWizardProgress() != nil {
				t.Fatalf("unexpected wizard state: %+v", offer)
			}
		})
	}
}

func TestFilingOffer_ReadOnlyAndWorkspaceScoped(t *testing.T) {
	h, store, root, _ := setupReviewFixture(t)
	ws := store.workspaces["ws-1"]
	route := "/api/workspaces/ws-1/file-janitor/workspace-offer"
	read := func(want string) {
		t.Helper()
		rec, body := serve(t, h, http.MethodGet, route, "")
		if rec.Code != 200 || rec.Header().Get("Cache-Control") != "no-store" || strings.Contains(rec.Body.String(), root) {
			t.Fatalf("offer: %d %s", rec.Code, rec.Body)
		}
		offer := body["offer"].(map[string]any)
		if offer["action"] != want || offer["workspace_id"] != "ws-1" || (offer["installed_at"] != nil) != (want != "add") {
			t.Fatalf("offer: %v", offer)
		}
	}
	read("setup")
	ws.RemoveInstalledCapability(workspace.CapabilityFileJanitor)
	read("add")
	for _, path := range []string{filepath.Join(root, "Filed"), filepath.Join(store.root, "ws-1", filejanitor.LegacyStateDirName)} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("observing touched %s: %v", path, err)
		}
	}
	for _, change := range []func(){func() { ws.OwnerUserID = "other" }, func() { ws.OwnerUserID = "local"; ws.Kind = "group" }, func() { ws.Kind = "workspace"; ws.Status = workspace.StatusCompleted }} {
		change()
		rec, _ := serve(t, h, http.MethodGet, route, "")
		if rec.Code != 404 {
			t.Fatalf("unexpected %d %s", rec.Code, rec.Body)
		}
	}
}
