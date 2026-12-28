package workspace

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

type unlinkBeforeTrashStore struct{ Store }

func (s unlinkBeforeTrashStore) Update(id string, fn func(*Workspace) error) error {
	if err := s.Store.Update(id, func(w *Workspace) error { return w.DeleteDirectoryReference("project") }); err != nil {
		return err
	}
	return s.Store.Update(id, fn)
}

func TestBaseTrashDoesNotRestoreUnlinkedProject(t *testing.T) {
	store := unlinkBeforeTrashStore{NewInMemoryStore()}
	ws := &Workspace{ID: "base", Name: "Base", Status: StatusActive, DirectoryReferences: []DirectoryReference{{ID: "project", Path: t.TempDir()}}, Attachments: []Attachment{{ID: "copy"}}}
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodPatch, "/", nil)
	r.SetPathValue("workspaceID", ws.ID)
	r.SetPathValue("attachmentId", "copy")
	w := httptest.NewRecorder()
	NewHTTPHandler(store, nil, nil).MoveToTrash(w, r)
	after, err := store.Get(ws.ID)
	if w.Code != 200 || err != nil || after.Attachments[0].DeletedAt == nil || len(after.DirectoryReferences) != 0 {
		t.Fatalf("stale attachment update: %d %v", w.Code, err)
	}
}
