package sessionhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/session"
)

// undoFixture is a conversation whose latest reply changed a note: the kept
// copy is the note before, the note is what the change wrote.
type undoFixture struct {
	keepFixture
	note *session.WorkspaceNote
	kept session.NoteVersion
}

const undoKeptContent = "## Menu\r\n\r\n- Duck breast\n\n  trailing spaces kept  \n"

func newUndoFixture(t *testing.T) undoFixture {
	t.Helper()
	f := newKeepFixture(t)
	ctx := context.Background()
	now := time.Now()
	kept := session.NoteVersion{Name: "Duck dinner", Content: undoKeptContent}
	note := &session.WorkspaceNote{ID: "note-menu", WorkspaceID: "ws-duck", Name: "Duck dinner for four", Content: "## Menu\n\n- Duck breast\n\n## Stock\n\n3 parts duck stock to 1 part dashi.", CreatedAt: now, UpdatedAt: now}
	if err := f.handler.store.CreateNote(ctx, note); err != nil {
		t.Fatal(err)
	}
	wrote := session.VersionOf(note)
	if err := f.handler.store.(session.ReplyMarkStore).RecordReplyNote(ctx, session.ReplyNoteChange{
		OperationID: "turn:" + f.reply.ID + ":note-menu", MessageID: f.reply.ID, WorkspaceID: "ws-duck", NoteID: note.ID,
		Kind: session.ReplyNoteUpdated, Kept: &kept, Wrote: &wrote,
	}); err != nil {
		t.Fatal(err)
	}
	return undoFixture{keepFixture: f, note: note, kept: kept}
}

func (f undoFixture) undo(t *testing.T, body map[string]string) (int, map[string]any) {
	t.Helper()
	raw, _ := json.Marshal(body)
	req := httptest.NewRequest(http.MethodPost, "/api/sessions/sess-duck/reply-notes/undo", bytes.NewReader(raw))
	w := httptest.NewRecorder()
	f.handler.HandleSessions(w, req)
	var decoded map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &decoded)
	return w.Code, decoded
}

func (f undoFixture) current(t *testing.T) *session.WorkspaceNote {
	t.Helper()
	note, err := f.handler.store.GetNote(context.Background(), f.note.ID)
	if err != nil {
		t.Fatal(err)
	}
	return note
}

func TestUndoReplyNote_PutsTheNoteBackExactlyAndTheReplyCanBeKeptAgain(t *testing.T) {
	f := newUndoFixture(t)
	status, body := f.undo(t, map[string]string{"message_id": f.reply.ID, "note_id": f.note.ID})
	if status != http.StatusOK {
		t.Fatalf("undo: %d %v", status, body)
	}
	undone, _ := body["undone"].(map[string]any)
	if undone["name"] != "Duck dinner" || undone["note_id"] != f.note.ID || undone["message_id"] != f.reply.ID {
		t.Fatalf("undone = %v", body)
	}
	// Character for character, name and content (FR14).
	if now := f.current(t); now.Name != f.kept.Name || now.Content != f.kept.Content {
		t.Fatalf("note after undo = %q %q", now.Name, now.Content)
	}
	// The reply's record is gone, so it shows its button again (FR16); the
	// session read agrees after a reload.
	if records, _ := body["reply_notes"].([]any); len(records) != 0 {
		t.Fatalf("records left on the reply: %v", body["reply_notes"])
	}
	if _, ok := f.sessionRead(t)["reply_notes"]; ok {
		t.Fatalf("a reload still shows the receipt")
	}
	// A double press or a retry undoes once and says it is done (FR17).
	f.note.Content = "unused"
	status, again := f.undo(t, map[string]string{"message_id": f.reply.ID, "note_id": f.note.ID})
	if status != http.StatusOK {
		t.Fatalf("repeat: %d %v", status, again)
	}
	if now := f.current(t); now.Content != f.kept.Content {
		t.Fatalf("a repeat changed the note: %q", now.Content)
	}
}

func TestUndoReplyNote_RefusesWhenTheNoteChangedSinceAndChangesNothing(t *testing.T) {
	f := newUndoFixture(t)
	ctx := context.Background()
	// Only what the note-file import can change still counts as the same.
	imported := f.current(t)
	imported.Content += "\n"
	if err := f.handler.store.UpdateNote(ctx, imported); err != nil {
		t.Fatal(err)
	}
	if read := f.sessionRead(t)["reply_notes"].([]any)[0].(map[string]any); read["undo"] != true {
		t.Fatalf("a trailing line break took Undo away: %v", read)
	}
	// The owner edits it on its page.
	edited := f.current(t)
	edited.Content = "## Menu\n\n- Duck legs"
	if err := f.handler.store.UpdateNote(ctx, edited); err != nil {
		t.Fatal(err)
	}
	status, body := f.undo(t, map[string]string{"message_id": f.reply.ID, "note_id": f.note.ID})
	if status != http.StatusConflict || body["error"] != "note_changed" || body["message"] != "This note has changed since, so it was not undone." {
		t.Fatalf("stale undo: %d %v", status, body)
	}
	if now := f.current(t); now.Content != "## Menu\n\n- Duck legs" {
		t.Fatalf("a stale undo changed the note: %q", now.Content)
	}
	// A later recorded change takes the copy: the earlier reply cannot undo.
	marks := f.handler.store.(session.ReplyMarkStore)
	later := &session.Message{Role: session.RoleAssistant, Content: "Rice too."}
	if err := f.handler.store.AddMessage(ctx, "sess-duck", later); err != nil {
		t.Fatal(err)
	}
	kept, wrote := session.VersionOf(f.current(t)), session.NoteVersion{Name: edited.Name, Content: edited.Content}
	if err := marks.RecordReplyNote(ctx, session.ReplyNoteChange{OperationID: "turn:later", MessageID: later.ID, WorkspaceID: "ws-duck", NoteID: f.note.ID, Kind: session.ReplyNoteUpdated, Kept: &kept, Wrote: &wrote}); err != nil {
		t.Fatal(err)
	}
	if status, body := f.undo(t, map[string]string{"message_id": f.reply.ID, "note_id": f.note.ID}); status != http.StatusConflict || body["error"] != "note_changed" {
		t.Fatalf("an older reply's undo: %d %v", status, body)
	}
}

func TestUndoReplyNote_RefusesWhatItCannotCheck(t *testing.T) {
	f := newUndoFixture(t)
	ctx := context.Background()
	cases := map[string]struct {
		body   map[string]string
		status int
		code   string
	}{
		"no reply":                    {map[string]string{"note_id": f.note.ID}, http.StatusBadRequest, "invalid_request"},
		"no note":                     {map[string]string{"message_id": f.reply.ID}, http.StatusBadRequest, "invalid_request"},
		"the owner's message":         {map[string]string{"message_id": f.asked.ID, "note_id": f.note.ID}, http.StatusNotFound, "reply_missing"},
		"another reply":               {map[string]string{"message_id": "not-a-reply", "note_id": f.note.ID}, http.StatusNotFound, "reply_missing"},
		"a note that does not exist":  {map[string]string{"message_id": f.reply.ID, "note_id": "note-other"}, http.StatusNotFound, "note_missing"},
		"a note it never changed":     {map[string]string{"message_id": f.reply.ID, "note_id": "note-plain"}, http.StatusConflict, "note_changed"},
		"a note in another workspace": {map[string]string{"message_id": f.reply.ID, "note_id": "note-elsewhere"}, http.StatusConflict, "note_changed"},
	}
	now := time.Now()
	if err := f.handler.store.CreateWorkspace(ctx, &session.Workspace{ID: "ws-other", Name: "Other", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	for _, note := range []*session.WorkspaceNote{
		{ID: "note-plain", WorkspaceID: "ws-duck", Name: "Plain", Content: "x", CreatedAt: now, UpdatedAt: now},
		{ID: "note-elsewhere", WorkspaceID: "ws-other", Name: "Elsewhere", Content: "x", CreatedAt: now, UpdatedAt: now},
	} {
		if err := f.handler.store.CreateNote(ctx, note); err != nil {
			t.Fatal(err)
		}
	}
	for name, tc := range cases {
		status, body := f.undo(t, tc.body)
		if status != tc.status || body["error"] != tc.code {
			t.Errorf("%s: %d %v", name, status, body)
		}
	}
	if now := f.current(t); now.Name != "Duck dinner for four" {
		t.Fatalf("a refused undo changed the note: %+v", now)
	}
	// Deleted on its page: the note, its record and its copy are gone.
	if err := f.handler.store.DeleteNote(ctx, f.note.ID); err != nil {
		t.Fatal(err)
	}
	if status, body := f.undo(t, map[string]string{"message_id": f.reply.ID, "note_id": f.note.ID}); status != http.StatusNotFound || body["error"] != "note_missing" {
		t.Fatalf("undo of a deleted note: %d %v", status, body)
	}
}

func TestUndoReplyNote_TwoPressesAtOnceUndoOnce(t *testing.T) {
	f := newUndoFixture(t)
	var wg sync.WaitGroup
	statuses := make([]int, 4)
	for i := range statuses {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			statuses[i], _ = f.undo(t, map[string]string{"message_id": f.reply.ID, "note_id": f.note.ID})
		}(i)
	}
	wg.Wait()
	for i, status := range statuses {
		if status != http.StatusOK {
			t.Fatalf("press %d: %d", i, status)
		}
	}
	if now := f.current(t); now.Content != f.kept.Content || now.Name != f.kept.Name {
		t.Fatalf("note = %+v", now)
	}
}
