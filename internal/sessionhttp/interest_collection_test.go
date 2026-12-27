package sessionhttp

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestInterestBasePrivateCollection(t *testing.T) {
	h, base := newInterestBase(t)
	idea := map[string]string{"id": uuid.NewString(), "kind": "idea", "title": "Take the ferry", "text": "Early morning"}
	link := map[string]string{"id": uuid.NewString(), "kind": "reference", "title": "Timetable", "address": "https://example.com/ferry"}
	for _, draft := range []map[string]string{link, idea, link, idea} {
		code, item, _ := postCollected(t, h, base.ID, draft)
		if code != http.StatusOK || item.ID != draft["id"] || item.Version == "" || item.Song != nil || item.Address != draft["address"] {
			t.Fatalf("unexpected result: %d %+v", code, item)
		}
	}
	view := listCollected(t, h, base.ID, "")
	if view.Total != 2 || len(view.Items) != 2 {
		t.Fatalf("not retry-safe: %+v", view)
	}
	notes, err := h.store.ListNotesByWorkspace(t.Context(), base.ID)
	if err != nil || len(notes) != 2 || len(session.NotesForAgents(notes)) != 0 {
		t.Fatalf("notes visible to agents: %+v %v", notes, err)
	}
	expectedTags := map[string]string{idea["id"]: session.NoteTagBaseIdea, link["id"]: session.NoteTagBaseReference}
	for _, n := range notes {
		if !slices.Contains(n.Tags, workspace.NoteTagOwnerOnly) || !slices.Contains(n.Tags, expectedTags[n.ID]) {
			t.Fatalf("unexpected tags: %v", n.Tags)
		}
	}
	path, err := h.workspaceStore.GetFolderPath(base.ID)
	if err != nil {
		t.Fatal(err)
	}
	files, err := os.ReadDir(filepath.Join(path, workspace.NotesDir))
	if err != nil || len(files) != 0 {
		t.Fatalf("mirrored a private note: %v %v", files, err)
	}
	idea["text"] = "later"
	if code, _, reason := postCollected(t, h, base.ID, idea); code != 409 || reason != "already_saved" {
		t.Fatal("overwrote an earlier save")
	}
	link["id"], link["address"] = uuid.NewString(), "http://127.0.0.1"
	if code, _, reason := postCollected(t, h, base.ID, link); code != 400 || reason != "address" {
		t.Fatal("unsafe address saved")
	}
}

func TestInterestBaseRefusesMusicAndForeignActions(t *testing.T) {
	h, base := newInterestBase(t)
	body := map[string]string{"id": uuid.NewString(), "kind": "idea", "title": "Train", "entry_id": "alpha"}
	if code, _, _ := postCollected(t, h, base.ID, body); code != http.StatusBadRequest || listCollected(t, h, base.ID, "").Total != 0 {
		t.Fatal("wrote a note with a song")
	}
	delete(body, "entry_id")
	if code, _, _ := postCollected(t, h, base.ID, body); code != http.StatusOK {
		t.Fatal(code)
	}
	if code, _, _ := postCollectedSong(t, h, base.ID, body["id"], `{"entry_id":"alpha"}`); code != 404 {
		t.Fatal("changed a song relation")
	}
	for _, action := range []http.HandlerFunc{h.MusicAdviceOptions, h.AskMusicAdvice, h.GetAssistantLibrarySummary} {
		rec := httptest.NewRecorder()
		action(rec, assistantProgramRequest(http.MethodPost, "/", base.ID, "{}"))
		if rec.Code != http.StatusNotFound {
			t.Fatalf("Music action: %d %s", rec.Code, rec.Body)
		}
	}
	ordinary, err := h.createFromTemplate(t.Context(), createWorkspaceRequest{Name: "Writing", Kind: "group", UnstaffedGroup: true})
	if err != nil {
		t.Fatal(err)
	}
	if code, _, _ := postCollected(t, h, ordinary, body); code != 404 {
		t.Fatal("ordinary group accepted a save")
	}
	h.currentUserID = func(context.Context) (string, error) { return "other", nil }
	rec := httptest.NewRecorder()
	h.ListMusicCollected(rec, assistantProgramRequest(http.MethodGet, "/collected", base.ID, ""))
	if rec.Code != 404 {
		t.Fatal("revealed foreign notes")
	}
	if code, _, _ := postCollected(t, h, base.ID, body); code != 404 {
		t.Fatal("foreign owner accepted")
	}
}

func TestInterestBaseFailedPrivacyTagRollsBackNote(t *testing.T) {
	h, base := newInterestBase(t)
	ctx, db := t.Context(), h.store.DB()
	draft := map[string]string{"id": uuid.NewString(), "kind": "idea", "title": "Private"}
	if _, err := db.ExecContext(ctx, `CREATE TRIGGER fail_privacy_tag BEFORE INSERT ON note_tags
		WHEN NEW.tag='owner-only' BEGIN SELECT RAISE(ABORT,'interrupted'); END`); err != nil {
		t.Fatal(err)
	}
	if code, _, _ := postCollected(t, h, base.ID, draft); code != 500 {
		t.Fatal(code)
	}
	if notes, err := h.store.ListNotesByWorkspace(ctx, base.ID); err != nil || len(notes) != 0 {
		t.Fatal("a private note was left behind", err)
	}
	if _, err := db.ExecContext(ctx, "DROP TRIGGER fail_privacy_tag"); err != nil {
		t.Fatal(err)
	}
	if code, item, _ := postCollected(t, h, base.ID, draft); code != 200 || item.ID != draft["id"] {
		t.Fatal("could not retry the same save")
	}
}
