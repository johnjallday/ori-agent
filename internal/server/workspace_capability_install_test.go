package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestIncompleteFilingCanOnlyBeRemoved(t *testing.T) {
	b := newBuiltTestBuilder(t, "")
	const id = "ws-capability-slice"
	ws := &workspace.Workspace{ID: id, Name: "Research Notes", FolderSlug: "research-notes", OwnerUserID: "local", Status: workspace.StatusActive, CreatedAt: time.Now(), UpdatedAt: time.Now(), Tasks: []workspace.Task{{ID: "task-1", Description: "Pre-existing task", Status: workspace.TaskStatusPending}}}
	if _, err := ws.AddInstalledCapability(workspace.InstalledCapability{ID: workspace.CapabilityFileJanitor, Version: 1, Source: workspace.InstallSourceInPlace}); err != nil {
		t.Fatal(err)
	}
	if err := b.workspaceStore.Save(ws); err != nil {
		t.Fatal(err)
	}
	call := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/workspaces/"+id+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		b.server.Handler().ServeHTTP(w, req)
		return w
	}
	if w := call(http.MethodGet, "/capabilities", ""); w.Code != 200 || !strings.Contains(w.Body.String(), `"management_only":true`) {
		t.Fatalf("management card: %d %s", w.Code, w.Body.String())
	}
	// Even without a Manager, a user must be able to stop monitoring or
	// remove an installation without staffing the workspace or entering it.
	checkGate := func(installed bool) {
		t.Helper()
		r := httptest.NewRequest(http.MethodGet, "/workspaces/"+ws.FolderSlug, nil)
		w := httptest.NewRecorder()
		b.server.Handler().ServeHTTP(w, r)
		body := w.Body.String()
		if w.Code != http.StatusOK || !strings.Contains(body, `id="managerSetupAction"`) || strings.Contains(body, `id="workspaceCommandView"`) {
			t.Fatalf("expected Manager gate, got %d: %.200s", w.Code, body)
		}
		if strings.Contains(body, `data-management-only="true"`) != installed || strings.Contains(body, `src="/js/modules/file-janitor-console.js"`) != installed {
			t.Fatalf("management mount disagrees with installation=%t", installed)
		}
	}
	checkGate(true)
	root := t.TempDir()
	for _, prefix := range []string{"/downloads-janitor", "/file-janitor"} {
		for _, action := range []string{"/setup", "/prepare-review", "/relink", "/content-consent", "/connections", "/batches/saved/picture/read-review", "/batches/saved/picture/read-lines", "/pause"} {
			if w := call(http.MethodPost, prefix+action, `{"path":"`+root+`","paused":false}`); w.Code < 400 || w.Code >= 500 {
				t.Fatalf("%s%s: %d %s", prefix, action, w.Code, w.Body.String())
			}
		}
	}
	for _, action := range []string{"install", "companion"} {
		if w := call(http.MethodPost, "/capabilities/file-janitor/"+action, `{}`); w.Code < 400 {
			t.Fatalf("accepted %s", action)
		}
	}
	if w := call(http.MethodDelete, "/capabilities/file-janitor", `{}`); w.Code != 200 {
		t.Fatalf("remove: %d %s", w.Code, w.Body.String())
	}
	if w := call(http.MethodGet, "/capabilities", ""); w.Code != 200 || strings.Contains(w.Body.String(), "file-janitor") {
		t.Fatal("reinstall offered")
	}
	checkGate(false)
	stored, err := b.workspaceStore.Get(id)
	if err != nil || !stored.CapabilityWasRemoved(workspace.CapabilityFileJanitor) || len(stored.DirectoryReferences) != 0 || len(stored.MCPBindings) != 0 || len(stored.AgentInstances) != 0 || len(stored.Tasks) != 1 || stored.Tasks[0].ID != "task-1" {
		t.Fatalf("unexpected workspace after removal: %+v %v", stored, err)
	}
}
