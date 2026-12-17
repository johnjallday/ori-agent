package server

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestIndependentFolderManager_InterruptedJournalReleasesDraftWithoutRepeatingCreation(t *testing.T) {
	for _, state := range []string{"accepted", "reconciliation_required", "complete"} {
		t.Run(state, func(t *testing.T) {
			f := withoutFiling(t)
			build, _ := seedEditableInbox(t, f)
			id := build["id"].(string)
			url := "/api/workspaces/build-sessions/" + id
			review := reviewEditedInbox(t, f, build, false)
			ctx := t.Context()
			store, db := f.builder.workspaceBuildStore, f.builder.sessionStore.DB()
			before, err := store.Read(ctx, "local")
			if err != nil {
				t.Fatal(err)
			}
			// Capture the actual provisional witness at the SQL acceptance boundary.
			if _, err := db.ExecContext(ctx, `CREATE TABLE manager_witness (receipt TEXT);
				CREATE TRIGGER capture_acceptance AFTER UPDATE ON workspace_creation_operations
				WHEN NEW.state='accepted' BEGIN INSERT INTO manager_witness VALUES(NEW.response_json); END`); err != nil {
				t.Fatal(err)
			}
			request := map[string]any{"version": build["version"], "review_revision": review["review_revision"]}
			status, result := f.call(t, http.MethodPost, url+"/manager-confirm", request)
			if status != http.StatusOK {
				t.Fatalf("confirm: %d %v", status, result)
			}
			workspaces, agents := len(f.builder.workspaceFileStore.CachedWorkspaces()), len(f.builder.st.ListAgents())
			if state != "complete" {
				if _, err := db.ExecContext(ctx, `UPDATE workspace_creation_operations SET state=?, response_json=(SELECT receipt FROM manager_witness) WHERE workspace_id=?`, state, result["workspace_id"]); err != nil {
					t.Fatal(err)
				}
			}
			// Restore the sidecar at the point where the process stopped. Do
			// not remove existing resources: their presence alone proves nothing.
			_, err = store.Mutate(ctx, "local", func(doc *personalassistant.WorkspaceBuildDocument) error {
				current := doc.Session(id)
				ref := current.ManagerCreation
				*current = *before.Session(id)
				if state != "accepted" {
					current.Status, current.ManagerCreation = personalassistant.WorkspaceBuildPreparing, ref
				}
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
			_, saved := f.call(t, http.MethodGet, url, nil)
			if saved["session"].(map[string]any)["manager_creation"] == nil {
				t.Fatal("reload lost the SQL witness")
			}
			read := reviewEditedInbox(t, f, build, false)
			want := "reconciliation_required"
			if state == "complete" {
				want = "hired"
			}
			if read["workspace_id"] != result["workspace_id"] || read["outcome"].(map[string]any)["state"] != want {
				t.Fatalf("unproven receipt or missing completion: %v", read)
			}
			doc, err := store.Read(ctx, "local")
			if err != nil || doc.Open() != nil || doc.Session(id).ManagerCreation == nil {
				t.Fatal("interruption orphaned the draft or occupied the open slot")
			}
			f.call(t, http.MethodPost, url+"/manager-confirm", request)
			if len(f.builder.workspaceFileStore.CachedWorkspaces()) != workspaces || len(f.builder.st.ListAgents()) != agents {
				t.Fatal("recovery repeated domain work")
			}
		})
	}
}

func TestIndependentFolderManager_StaleMapRevisionKeepsHandoffAndGoalMustMatch(t *testing.T) {
	f := withoutFiling(t)
	build, _ := seedEditableInbox(t, f)
	review := reviewEditedInbox(t, f, build, false)
	point := map[string]int{"x": 740, "y": 342}
	other := build["placement_source"].(map[string]any)["target"].(map[string]any)["workspace_id"].(string)
	status, body := f.call(t, http.MethodPatch, "/api/workspace-map/layout", map[string]any{"operations": []any{map[string]any{"op": "set_positions", "positions": map[string]any{other: point}}}})
	if status != http.StatusOK {
		t.Fatalf("move: %v", body)
	}
	request := map[string]any{"version": build["version"], "review_revision": review["review_revision"], "position": point, "layout_revision": 0}
	status, result := f.call(t, http.MethodPost, "/api/workspaces/build-sessions/"+build["id"].(string)+"/manager-confirm", request)
	if status != http.StatusOK || result["position_saved"] != false {
		t.Fatalf("overlapping placement claimed success: %d %v", status, result)
	}
	id := result["workspace_id"].(string)
	layout, err := f.builder.workspaceMapService.Load(t.Context(), "local")
	if _, placed := layout.Positions[id]; placed || err != nil || layout.Positions[other].X != 740 {
		t.Fatal("stale candidate changed the layout")
	}
	if err := f.builder.workspaceFileStore.Update(id, func(ws *workspace.Workspace) error { ws.Mission = ""; return nil }); err != nil {
		t.Fatal(err)
	}
	read := reviewEditedInbox(t, f, build, false)
	if read["outcome"].(map[string]any)["state"] != "reconciliation_required" {
		t.Fatal("reported an unverified goal as hired")
	}
}

func TestIndependentFolderManager_ExistingSidecarIsRefusedBeforeAcceptance(t *testing.T) {
	f := withoutFiling(t)
	build, _ := seedEditableInbox(t, f)
	review := reviewEditedInbox(t, f, build, false)
	if err := os.Mkdir(filepath.Join(f.builder.workspaceFileStore.BasePath(), "desktop"), 0o750); err != nil {
		t.Fatal(err)
	}
	request := map[string]any{"version": build["version"], "review_revision": review["review_revision"]}
	status, _ := f.call(t, http.MethodPost, "/api/workspaces/build-sessions/"+build["id"].(string)+"/manager-confirm", request)
	doc, err := f.builder.workspaceBuildStore.Read(t.Context(), "local")
	if status != http.StatusConflict || err != nil || doc.Open() == nil || doc.Open().Status != personalassistant.WorkspaceBuildOpen || doc.Open().ManagerCreation != nil {
		t.Fatal("known sidecar conflict stranded the build")
	}
}
