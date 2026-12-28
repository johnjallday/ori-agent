package sessionhttp

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestGuidedTagsRecheckLocalOwnerAndListingGrant(t *testing.T) {
	h, managed, _, cleanup := templateTestEnv(t)
	defer cleanup()
	home := canonicalAnchorTestDir(t)
	root := filepath.Join(home, "Documents")
	if err := os.Mkdir(root, 0750); err != nil {
		t.Fatal(err)
	}
	policy := filesearch.Policy{Home: home, Protected: []string{managed}}
	local := true
	allowed := func(_ *http.Request, owner string) bool { return local && owner == "local" }
	h.SetGuidedDocumentsLook(allowed, policy.DocumentsWitness)
	h.SetFolderManagerService(folderagent.NewService(folderagent.Deps{Store: folderagent.NewStore(h.workspaceStore.GetFolderPath)}))
	material, _ := documentsCreationMaterial(t, h, "Shelves", root)
	op, digest := reviewCreationOperation(t, h, material)
	w, result := creationOperationRequest(t, h, http.MethodPost, "/"+op+"/confirm", map[string]any{"review_digest": digest})
	if w.Code != 201 {
		t.Fatal(w.Body)
	}
	id := result["folder"].(map[string]any)["id"].(string)
	h.SetFolderSearch(&filesearch.Service{Options: filesearch.Options{DB: h.store.DB().DB, Policy: func() filesearch.Policy { return policy }}}, allowed)
	route := "document-tags"
	request := func(body string, want int) {
		t.Helper()
		w := httptest.NewRecorder()
		h.HandleWorkspaces(w, httptest.NewRequest(http.MethodPost, "/api/workspaces/"+id+"/"+route, strings.NewReader(body)))
		if w.Code != want || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
	}
	const review = `{"action":"review"}`
	request(review, 200)
	req := httptest.NewRequest(http.MethodPost, "/api/workspaces/"+id+"/document-tags", nil)
	grant, err := h.tagScope(req, "local", id)
	if err != nil || grant.ReadBinding == "" {
		t.Fatal("missing original content binding", err)
	}
	if err := h.workspaceStore.Update(id, func(ws *workspace.Workspace) error {
		ws.MCPBindings[0].AllowedTools = []string{"list_directory"}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	grant, err = h.tagScope(req, "local", id)
	if err != nil || grant.ReadBinding != "" {
		t.Fatal("listing-only grant should leave only names available", err)
	}
	request(`{"action":"rows","reference":"foreign","paths":["Example.txt"]}`, 403)
	request(`{"action":"text","approval":"invented"}`, 409)
	request(`{"action":"review","owner":"someone"}`, 400)
	route = "document-collections"
	request(`{"action":"list"}`, 200)
	request(`{"action":"list","owner":"someone"}`, 400)
	local = false
	request(`{"action":"list"}`, 403)
	route = "document-tags"
	request(review, 403)
	local = true
	if err := h.workspaceStore.Update(id, func(ws *workspace.Workspace) error { ws.MCPBindings[0].Enabled = false; return nil }); err != nil {
		t.Fatal(err)
	}
	request(review, 403)
	route = "document-collections"
	request(`{"action":"list"}`, 403)
}
