package sessionhttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/userprofile"
)

func TestEverydayDocumentsDraftRequiresLocalOwnerButNotLibrary(t *testing.T) {
	h, _ := everydayFixture(t)
	row := staffedEveryday(t, h, 0)
	id := row.WorkspaceID
	local := false
	h.SetEverydayLookCheck(func(_ *http.Request, owner string) bool { return local && owner == userprofile.LocalUserID })
	draft := func() *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.handleFolderManagerDraft(w, httptest.NewRequest(http.MethodGet, "/", nil), id)
		return w
	}
	post := func(body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.handleDocumentsFirstLook(w, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body)), id)
		return w
	}
	if draft().Code != http.StatusNoContent || post(`{"action":"dismiss"}`).Code != http.StatusForbidden {
		t.Fatal("non-local request admitted")
	}
	for _, action := range []string{"list_inside", "list_more", "review_names", "review_selected", "collection", "create_collection", "save_collection", "undo_collection"} {
		if post(`{"action":"`+action+`"}`).Code != http.StatusForbidden {
			t.Fatal("non-local report action", action)
		}
	}
	local = true
	w := draft()
	var result struct {
		Manager     struct{ Name string }
		Link        string `json:"look_link"`
		Everyday    bool   `json:"everyday_documents"`
		Unavailable bool   `json:"library_unavailable"`
	}
	if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "no-store" || json.Unmarshal(w.Body.Bytes(), &result) != nil || result.Manager.Name != row.Manager || !strings.HasPrefix(result.Link, "everyday:") || !result.Everyday || !result.Unavailable {
		t.Fatalf("metadata-only draft: %d %s", w.Code, w.Body)
	}
	if h.DocumentsLibrarian(t.Context(), userprofile.LocalUserID, id) != "" {
		t.Fatal("a metadata manager gained Library authority")
	}
	for _, body := range []string{
		`{"action":"list_inside"}`,
		`{"action":"list_inside","name":"Notes","approval":"old"}`,
		`{"action":"list_inside","name":"Notes","selection":{"names":["Notes"]}}`,
		`{"action":"list_inside","name":"Notes","folders":["Other"]}`,
		`{"action":"read_once"}`, `{"action":"review_read","approval":"replay"}`, `{"action":"keep","approval":"replay"}`, `{"action":"list","path":"/"}`, `{"action":"list_more","cursor":500}`, `{"action":"review_names"}`, `{"action":"review_names","collection_id":"foreign"}`, `{"action":"collection","suggestion_id":"mixed"}`} {
		if w := post(body); w.Code != http.StatusBadRequest || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("mixed or unrecognized choice %s: %d", body, w.Code)
		}
	}
	for _, action := range []string{"collection", "locate_folder", "review_selected", "create_collection", "save_collection", "convert_group", "edit_collection", "remove_collection", "undo_collection"} {
		if post(`{"action":"`+action+`"}`).Code != http.StatusForbidden {
			t.Fatal("metadata-only manager admitted to Library", action)
		}
	}
	if post(`{"action":"dismiss","revision":"invented"}`).Code != http.StatusConflict {
		t.Fatal("a draft authorized a decision without a report")
	}
}
