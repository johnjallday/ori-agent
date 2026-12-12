package sessionhttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestLinkedDocumentsLibraryRequiresTheManagersCurrentDocumentsLook(t *testing.T) {
	env := newHireLookEnv(t)
	h := env.h
	if code, _ := env.hire(t, `{"mode":"create","name":"Index Keeper"}`, true); code != http.StatusOK {
		t.Fatal(code)
	}
	// The host identifies Documents, independently of the displayed names.
	root := env.folders["Stems"]
	local := true
	h.SetGuidedDocumentsLook(func(_ *http.Request, owner string) bool { return local && owner == "local" },
		func(path string, _ time.Time) string {
			if path == root {
				return "documents"
			}
			return ""
		})
	dir := t.TempDir()
	records := folderagent.NewStore(func(string) (string, error) { return dir, nil })
	h.SetFolderManagerService(folderagent.NewService(folderagent.Deps{
		Store:      records,
		LinkedLead: func(string, string) (string, string, bool) { return "Index Keeper", "Album", true },
		LinkedFolder: func(_, _, link string) (string, string, bool) {
			return env.folders["Stems"], "original", link == "stems"
		},
	}))
	draft := func() map[string]any {
		t.Helper()
		w := httptest.NewRecorder()
		h.HandleWorkspaces(w, httptest.NewRequest(http.MethodGet, "/api/workspaces/album/folder-manager-draft", nil))
		if w.Code == http.StatusNoContent {
			return nil
		}
		var result map[string]any
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &result) != nil {
			t.Fatalf("draft %d %s", w.Code, w.Body)
		}
		return result
	}
	librarian := func() string { return h.DocumentsLibrarian(t.Context(), "local", "album") }
	if draft() != nil || librarian() != "" {
		t.Fatal("a link without a look supplied Library access")
	}
	if err := records.Create(&folderagent.Record{
		WorkspaceID: "album", OwnerUserID: "local", AgentName: "Index Keeper", TicketID: "t",
		Link: "stems", LinkWitness: "original", State: folderagent.StateReported,
	}); err != nil {
		t.Fatal(err)
	}
	d := draft()
	if d["documents_link"] != "stems" || d["look_link"] != nil || librarian() != "Index Keeper" {
		t.Fatalf("missing linked Library or offered a second look: %v", d)
	}
	if h.DocumentsLibrarian(t.Context(), "someone else", "album") != "" {
		t.Fatal("another owner got the Library")
	}
	local = false
	if draft() != nil {
		t.Fatal("offered Library remotely")
	}
	local = true
	root = env.folders["Ori Music Demo"]
	if draft() != nil || librarian() != "" {
		t.Fatal("the look on another folder qualified")
	}
	root = env.folders["Stems"]
	if err := h.workspaceTaskStore.Update("album", func(ws *workspace.Workspace) error {
		ws.SetSharedData(guidedPurposeKey, documentsPurpose)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if draft() != nil || librarian() != "" {
		t.Fatal("a failed guided verification fell back to a linked look")
	}
}
