package sessionhttp

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/session"
)

func TestFindRecordedNoteTitlesWithinWorkspace(t *testing.T) {
	h, done := createTestHandler(t)
	defer done()
	ws := createTestWorkspace(t, h, "Find targets")
	other := createTestWorkspace(t, h, "Other workspace")
	now := time.Now()
	for i := 0; i < 53; i++ {
		owner, name := ws, "Night Drive"
		if i == 51 {
			owner = other
		}
		if i == 52 {
			name = "Unrelated title"
		}
		if err := h.store.CreateNote(t.Context(), &session.WorkspaceNote{ID: fmt.Sprintf("note-%d", i), WorkspaceID: owner, Name: name, Content: "Night Drive", CreatedAt: now, UpdatedAt: now}); err != nil {
			t.Fatal(err)
		}
	}
	read := func(id string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		h.HandleWorkspaceNotes(rec, httptest.NewRequest("GET", "/api/workspaces/"+id+"/notes?title=night", nil))
		return rec
	}
	rec := read(ws)
	var data struct {
		Notes []map[string]string `json:"notes"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &data); err != nil || rec.Code != 200 || len(data.Notes) != 51 {
		t.Fatalf("expected 51 own title matches, got %d (%d), err=%v", len(data.Notes), rec.Code, err)
	}
	for _, n := range data.Notes {
		if n["id"] == "note-51" || n["id"] == "note-52" || len(n) != 2 {
			t.Fatalf("unexpected match: %v", n)
		}
	}
	if rec := read("removed"); rec.Code != 404 {
		t.Fatalf("missing workspace returned %d", rec.Code)
	}
}
