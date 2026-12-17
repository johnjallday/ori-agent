package server

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

func withoutFiling(t *testing.T) *draftServerFixture {
	t.Helper()
	f := newDraftServerFixtureWithHome(t, t.TempDir(), func(b *ServerBuilder) { b.newFileJanitor = nil })
	if f.builder.fileJanitorService != nil || f.builder.fileJanitorHandler != nil || f.builder.fileJanitorAutomation != nil {
		t.Fatal("Filing must be absent from the server, not just uninstalled from the workspace")
	}
	f.builder.sessionHandler.SetProjectTemplateResolver(func(id, path string) (projecttemplates.Template, error) {
		if id == "file-janitor" || id == "downloads-janitor" {
			t.Errorf("folder hire tried to resolve %q", id)
		}
		return projecttemplates.Template{}, errors.New("blueprint library unavailable")
	})
	if _, ok := f.builder.st.GetAgent("File Curator"); ok {
		t.Fatal("fixture must not include a curator")
	}
	return f
}

func TestIndependentFolderManager_RecoverAndMoveWithoutRepeatingHire(t *testing.T) {
	for _, unavailable := range []bool{false, true} {
		t.Run(map[bool]string{false: "lost response", true: "layout unavailable"}[unavailable], func(t *testing.T) {
			f := withoutFiling(t)
			before, profiles := len(f.builder.workspaceFileStore.CachedWorkspaces()), len(f.builder.st.ListAgents())
			build, root := seedEditableInbox(t, f)
			draft := build["draft"].(map[string]any)
			draft["name"], draft["mission"] = "Receipts", "Review receipts with me"
			draft["role_staffing"].([]any)[0].(map[string]any)["name"] = "Paper Manager"
			build = saveEditedInbox(t, f, build, false)
			review := reviewEditedInbox(t, f, build, false)
			url := "/api/workspaces/build-sessions/" + build["id"].(string)
			point := map[string]any{"x": 856, "y": 456}
			request := map[string]any{"version": build["version"], "review_revision": review["review_revision"], "position": point}
			for _, action := range []string{"janitor-prepare", "janitor-review"} {
				if status, _ := f.call(t, http.MethodPost, url+"/"+action, map[string]any{"version": build["version"]}); status < 400 {
					t.Fatal("manager draft admitted by Filing")
				}
			}
			service := f.builder.workspaceMapService
			if unavailable {
				f.builder.workspaceMapService = nil
			}
			// Lose the actual response. Reconstruct only from persisted state.
			f.call(t, http.MethodPost, url+"/manager-confirm", request)
			f.builder.workspaceMapService = service
			_, read := f.call(t, http.MethodGet, url, nil)
			resumed := read["session"].(map[string]any)
			result := reviewEditedInbox(t, f, resumed, false)
			if result["state"] != "accepted" || result["position_saved"] != !unavailable || result["outcome"].(map[string]any)["state"] != "hired" {
				t.Fatalf("lost acceptance: %v", result)
			}
			id := result["workspace_id"].(string)
			ws, err := f.builder.workspaceFileStore.Get(id)
			if err != nil || !ws.IsAnchored() || len(ws.DirectoryReferences) != 1 || ws.DirectoryReferences[0].Path != canonicalFolderPath(t, root) || ws.EntryAgentName() != "Paper Manager" || ws.Name != "Receipts" || len(ws.AgentInstances) != 1 || len(ws.Tasks) != 0 || len(ws.MCPBindings) != 1 || ws.MCPBindings[0].Enabled || !ws.MCPBindings[0].ExplicitAccess || ws.HasInstalledCapability("file-janitor") {
				t.Fatalf("unexpected workspace: %+v %v", ws, err)
			}
			layout, err := service.Load(t.Context(), "local")
			if err != nil || (!unavailable && (layout.Positions[id].X != 856 || layout.Positions[id].Y != 456)) {
				t.Fatalf("missing reviewed point: %v %v", layout.Positions, err)
			}
			point["x"] = 920
			if status, body := f.call(t, http.MethodPatch, "/api/workspace-map/layout", map[string]any{"operations": []any{map[string]any{"op": "set_positions", "positions": map[string]any{id: point}}}}); status != 200 {
				t.Fatalf("position only: %d %v", status, body)
			}
			point["x"] = 856
			status, replay := f.call(t, http.MethodPost, url+"/manager-confirm", request)
			layout, err = service.Load(t.Context(), "local")
			if err != nil || status != 200 || replay["workspace_id"] != id || layout.Positions[id].X != 920 || len(f.builder.workspaceFileStore.CachedWorkspaces()) != before+1 || len(f.builder.st.ListAgents()) != profiles+1 {
				t.Fatal("replay duplicated a hire or overwrote the repaired position")
			}
			entries, err := os.ReadDir(root)
			if err != nil || len(entries) != 1 || entries[0].Name() != "invoice.pdf" {
				t.Fatal("source directory changed")
			}
			if data, err := os.ReadFile(filepath.Join(root, "invoice.pdf")); err != nil || string(data) != "unchanged synthetic source" {
				t.Fatal("source file changed")
			}
		})
	}
}

func TestIndependentFolderManager_ProtectedAliasAndReplacedSelectionCannotGrantAccess(t *testing.T) {
	f := withoutFiling(t)
	before, profiles := len(f.builder.workspaceFileStore.CachedWorkspaces()), len(f.builder.st.ListAgents())
	alias := filepath.Join(os.Getenv("HOME"), "Looks Safe")
	if err := os.Symlink(os.Getenv("ORI_DATA_DIR"), alias); err != nil {
		t.Fatal(err)
	}
	status, selection := f.call(t, http.MethodPost, "http://localhost/api/folder-picker/select-path", map[string]any{"path": alias})
	if status < 400 || selection["selection_token"] != nil {
		t.Fatalf("protected alias received a selection: %d %v", status, selection)
	}
	build, root := seedEditableInbox(t, f)
	review := reviewEditedInbox(t, f, build, false)
	if err := os.Rename(root, root+"-original"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(root, 0o750); err != nil {
		t.Fatal(err)
	}
	status, response := f.call(t, http.MethodPost, "/api/workspaces/build-sessions/"+build["id"].(string)+"/manager-confirm", map[string]any{
		"version": build["version"], "review_revision": review["review_revision"],
	})
	if status != http.StatusConflict || response["workspace_id"] != nil {
		t.Fatalf("replaced selection was accepted: %d %v", status, response)
	}
	if len(f.builder.workspaceFileStore.CachedWorkspaces()) != before || len(f.builder.st.ListAgents()) != profiles {
		t.Fatal("refused selection created resources")
	}
	if entries, err := os.ReadDir(root); err != nil || len(entries) != 0 {
		t.Fatal("replacement was modified")
	}
}

func TestIndependentFolderManager_CancelCreatesNothing(t *testing.T) {
	f := withoutFiling(t)
	before, profiles := len(f.builder.workspaceFileStore.CachedWorkspaces()), len(f.builder.st.ListAgents())
	build, _ := seedEditableInbox(t, f)
	draft := build["draft"].(map[string]any)
	role := draft["role_staffing"].([]any)[0].(map[string]any)
	if draft["blank"] != true || draft["template_id"] != nil || role["role_id"] != "manager" || role["name"] != "Desktop Manager" {
		t.Fatalf("not an ordinary manager: %v", draft)
	}
	draft["name"], draft["mission"], role["name"] = "Archive", "Find invoices", "Invoice manager"
	build = saveEditedInbox(t, f, build, false)
	if status, response := f.call(t, http.MethodPost, "/api/workspaces/build-sessions/"+build["id"].(string)+"/abandon", map[string]any{"version": build["version"]}); status != http.StatusOK {
		t.Fatalf("cancel: %d %v", status, response)
	}
	if len(f.builder.workspaceFileStore.CachedWorkspaces()) != before || len(f.builder.st.ListAgents()) != profiles {
		t.Fatal("draft or cancellation created resources")
	}
}
