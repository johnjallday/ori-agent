package sessionhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/session"
)

// keepFixture is a workspace conversation with the entry agent: the owner's
// message and the agent's reply, stored with blank space around it.
type keepFixture struct {
	handler *Handler
	reply   *session.Message
	asked   *session.Message
}

const keepReplyText = "\n  This looks like a good three-course duck dinner for four.\n\n| Course | How I'd serve it |\n|---|---|\n| **Appetizer** | Rillettes |\n  \n"

func newKeepFixture(t *testing.T) keepFixture {
	t.Helper()
	handler, _ := createTestHandler(t)
	ctx := context.Background()
	now := time.Now()
	if err := handler.store.CreateWorkspace(ctx, &session.Workspace{ID: "ws-duck", Name: "Duck Course", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	if err := handler.store.CreateSession(ctx, &session.Session{ID: "sess-duck", Title: "Menu", AgentName: "Duck Course Manager", FolderID: "ws-duck", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	asked := &session.Message{Role: session.RoleUser, Content: "How does this look?"}
	reply := &session.Message{Role: session.RoleAssistant, Content: keepReplyText}
	for _, message := range []*session.Message{asked, reply} {
		if err := handler.store.AddMessage(ctx, "sess-duck", message); err != nil {
			t.Fatal(err)
		}
	}
	return keepFixture{handler: handler, reply: reply, asked: asked}
}

func (f keepFixture) keep(t *testing.T, sessionID string, body map[string]string) (int, map[string]any) {
	t.Helper()
	raw, _ := json.Marshal(body)
	req := httptest.NewRequest(http.MethodPost, "/api/sessions/"+sessionID+"/reply-notes", bytes.NewReader(raw))
	w := httptest.NewRecorder()
	f.handler.HandleSessions(w, req)
	var decoded map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &decoded)
	return w.Code, decoded
}

func (f keepFixture) notes(t *testing.T) []session.WorkspaceNoteListItem {
	t.Helper()
	notes, err := f.handler.store.ListNotesByWorkspace(context.Background(), "ws-duck")
	if err != nil {
		t.Fatal(err)
	}
	return notes
}

func (f keepFixture) sessionRead(t *testing.T) map[string]any {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/sessions/sess-duck", nil)
	w := httptest.NewRecorder()
	f.handler.HandleSessions(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("session read: %d %s", w.Code, w.Body.String())
	}
	var decoded map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &decoded); err != nil {
		t.Fatal(err)
	}
	return decoded
}

func receiptOf(t *testing.T, body map[string]any) map[string]any {
	t.Helper()
	receipt, ok := body["receipt"].(map[string]any)
	if !ok {
		t.Fatalf("no receipt in %v", body)
	}
	return receipt
}

func TestKeepReply_SavesTheStoredReplyExactlyAsOneNote(t *testing.T) {
	f := newKeepFixture(t)
	status, body := f.keep(t, "sess-duck", map[string]string{"message_id": f.reply.ID, "name": "  Duck dinner menu  ", "operation_id": "op-1"})
	if status != http.StatusCreated {
		t.Fatalf("status %d: %v", status, body)
	}
	receipt := receiptOf(t, body)
	noteID, _ := receipt["note_id"].(string)
	if receipt["name"] != "Duck dinner menu" || receipt["created"] != true || receipt["href"] != "/notes/"+noteID || receipt["message_id"] != f.reply.ID {
		t.Fatalf("receipt = %v", receipt)
	}
	note, err := f.handler.store.GetNote(context.Background(), noteID)
	if err != nil {
		t.Fatal(err)
	}
	want := "This looks like a good three-course duck dinner for four.\n\n| Course | How I'd serve it |\n|---|---|\n| **Appetizer** | Rillettes |"
	if note.Content != want || note.Name != "Duck dinner menu" || note.WorkspaceID != "ws-duck" {
		t.Fatalf("note = %+v", note)
	}

	// The session read the drawer already makes carries the receipt (FR26).
	read := f.sessionRead(t)
	kept, _ := read["reply_notes"].([]any)
	if len(kept) != 1 {
		t.Fatalf("reply_notes = %v", read["reply_notes"])
	}
	first := kept[0].(map[string]any)
	if first["message_id"] != f.reply.ID || first["note_id"] != noteID || first["name"] != "Duck dinner menu" || first["href"] != "/notes/"+noteID {
		t.Fatalf("reply note = %v", first)
	}
	if messages, _ := read["messages"].([]any); len(messages) != 2 {
		t.Fatalf("the session itself is still read: %v", read["messages"])
	}
}

func TestKeepReply_TheSameSaveTwiceMakesOneNote(t *testing.T) {
	f := newKeepFixture(t)
	request := map[string]string{"message_id": f.reply.ID, "name": "Menu", "operation_id": "op-1"}
	status, first := f.keep(t, "sess-duck", request)
	if status != http.StatusCreated {
		t.Fatalf("first: %d %v", status, first)
	}
	request["name"] = "A name typed after a lost response"
	status, second := f.keep(t, "sess-duck", request)
	if status != http.StatusOK || receiptOf(t, second)["created"] != false {
		t.Fatalf("second: %d %v", status, second)
	}
	if receiptOf(t, first)["note_id"] != receiptOf(t, second)["note_id"] || receiptOf(t, second)["name"] != "Menu" {
		t.Fatalf("a repeated save made or renamed a note: %v %v", first, second)
	}
	if notes := f.notes(t); len(notes) != 1 {
		t.Fatalf("notes = %d", len(notes))
	}
}

func TestKeepReply_ASecondTabGetsTheNoteTheFirstMade(t *testing.T) {
	f := newKeepFixture(t)
	_, first := f.keep(t, "sess-duck", map[string]string{"message_id": f.reply.ID, "name": "Menu", "operation_id": "tab-one"})
	status, second := f.keep(t, "sess-duck", map[string]string{"message_id": f.reply.ID, "name": "Other", "operation_id": "tab-two"})
	if status != http.StatusOK || receiptOf(t, second)["note_id"] != receiptOf(t, first)["note_id"] || receiptOf(t, second)["name"] != "Menu" {
		t.Fatalf("second tab: %d %v", status, second)
	}
	if notes := f.notes(t); len(notes) != 1 {
		t.Fatalf("notes = %d", len(notes))
	}
}

func TestKeepReply_NeverChangesAnExistingNoteOfTheSameName(t *testing.T) {
	f := newKeepFixture(t)
	ctx := context.Background()
	now := time.Now()
	existing := &session.WorkspaceNote{ID: "note-existing", WorkspaceID: "ws-duck", Name: "Menu", Content: "the owner's own menu", CreatedAt: now, UpdatedAt: now}
	if err := f.handler.store.CreateNote(ctx, existing); err != nil {
		t.Fatal(err)
	}
	status, body := f.keep(t, "sess-duck", map[string]string{"message_id": f.reply.ID, "name": "Menu", "operation_id": "op-1"})
	if status != http.StatusCreated || receiptOf(t, body)["note_id"] == existing.ID {
		t.Fatalf("keep: %d %v", status, body)
	}
	kept, err := f.handler.store.GetNote(ctx, existing.ID)
	if err != nil || kept.Content != "the owner's own menu" || kept.Name != "Menu" {
		t.Fatalf("the existing note changed: %+v %v", kept, err)
	}
	if notes := f.notes(t); len(notes) != 2 {
		t.Fatalf("notes = %d", len(notes))
	}
}

func TestKeepReply_RefusesWithoutSavingAnything(t *testing.T) {
	f := newKeepFixture(t)
	ctx := context.Background()
	now := time.Now()
	if err := f.handler.store.CreateSession(ctx, &session.Session{ID: "sess-loose", Title: "No workspace", AgentName: "Duck Course Manager", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	loose := &session.Message{Role: session.RoleAssistant, Content: "A reply outside any workspace."}
	if err := f.handler.store.AddMessage(ctx, "sess-loose", loose); err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name    string
		session string
		body    map[string]string
		status  int
		code    string
		message string
	}{
		{"an empty name", "sess-duck", map[string]string{"message_id": f.reply.ID, "name": "   ", "operation_id": "op-1"}, http.StatusUnprocessableEntity, replyNoteCodeNameRequired, "Give the note a name."},
		{"the owner's own message", "sess-duck", map[string]string{"message_id": f.asked.ID, "name": "Mine", "operation_id": "op-2"}, http.StatusUnprocessableEntity, replyNoteCodeNotKeepable, replyNoteNotReplyMessage},
		{"a reply that is not in the conversation", "sess-duck", map[string]string{"message_id": "not-a-message", "name": "Gone", "operation_id": "op-3"}, http.StatusNotFound, replyNoteCodeReplyMissing, replyNoteMissingMessage},
		{"a conversation that is gone", "sess-deleted", map[string]string{"message_id": f.reply.ID, "name": "Gone", "operation_id": "op-4"}, http.StatusNotFound, replyNoteCodeReplyMissing, replyNoteMissingMessage},
		{"a conversation outside a workspace", "sess-loose", map[string]string{"message_id": loose.ID, "name": "Loose", "operation_id": "op-5"}, http.StatusUnprocessableEntity, replyNoteCodeNotKeepable, replyNoteNotReplyMessage},
		{"no operation id", "sess-duck", map[string]string{"message_id": f.reply.ID, "name": "Menu"}, http.StatusBadRequest, replyNoteCodeInvalid, ""},
		{"an operation id that is not a token", "sess-duck", map[string]string{"message_id": f.reply.ID, "name": "Menu", "operation_id": "../x"}, http.StatusBadRequest, replyNoteCodeInvalid, ""},
	}
	for _, tc := range cases {
		status, body := f.keep(t, tc.session, tc.body)
		if status != tc.status || body["error"] != tc.code || (tc.message != "" && body["message"] != tc.message) {
			t.Errorf("%s: %d %v", tc.name, status, body)
		}
	}
	if notes := f.notes(t); len(notes) != 0 {
		t.Fatalf("a refused save made %d notes", len(notes))
	}
}

func TestKeepReply_AConversationDeletedInAnotherTab(t *testing.T) {
	f := newKeepFixture(t)
	ctx := context.Background()
	// A save that already happened still gets its receipt after the delete.
	_, first := f.keep(t, "sess-duck", map[string]string{"message_id": f.reply.ID, "name": "Menu", "operation_id": "op-1"})
	if err := f.handler.store.DeleteSession(ctx, "sess-duck"); err != nil {
		t.Fatal(err)
	}
	status, again := f.keep(t, "sess-duck", map[string]string{"message_id": f.reply.ID, "name": "Menu", "operation_id": "op-1"})
	if status != http.StatusOK || receiptOf(t, again)["note_id"] != receiptOf(t, first)["note_id"] {
		t.Fatalf("retry after delete: %d %v", status, again)
	}
	// A new save says the reply is gone, and saves nothing.
	status, refused := f.keep(t, "sess-duck", map[string]string{"message_id": f.reply.ID, "name": "Menu", "operation_id": "op-2"})
	if status != http.StatusNotFound || refused["message"] != replyNoteMissingMessage {
		t.Fatalf("new save after delete: %d %v", status, refused)
	}
	if notes := f.notes(t); len(notes) != 1 {
		t.Fatalf("notes = %d", len(notes))
	}
}

func TestKeepReply_ADeletedNoteMakesTheReplyKeepableAgainAndARenameShows(t *testing.T) {
	f := newKeepFixture(t)
	ctx := context.Background()
	_, first := f.keep(t, "sess-duck", map[string]string{"message_id": f.reply.ID, "name": "Menu", "operation_id": "op-1"})
	noteID := receiptOf(t, first)["note_id"].(string)

	note, err := f.handler.store.GetNote(ctx, noteID)
	if err != nil {
		t.Fatal(err)
	}
	note.Name = "Duck menu, final"
	if err := f.handler.store.UpdateNote(ctx, note); err != nil {
		t.Fatal(err)
	}
	kept, _ := f.sessionRead(t)["reply_notes"].([]any)
	if len(kept) != 1 || kept[0].(map[string]any)["name"] != "Duck menu, final" {
		t.Fatalf("after rename: %v", kept)
	}

	if err := f.handler.store.DeleteNote(ctx, noteID); err != nil {
		t.Fatal(err)
	}
	if read := f.sessionRead(t); read["reply_notes"] != nil {
		t.Fatalf("a deleted note still shows: %v", read["reply_notes"])
	}
	status, again := f.keep(t, "sess-duck", map[string]string{"message_id": f.reply.ID, "name": "Menu again", "operation_id": "op-2"})
	if status != http.StatusCreated || receiptOf(t, again)["note_id"] == noteID {
		t.Fatalf("keep after delete: %d %v", status, again)
	}
}

func TestSessionRead_AConversationOutsideAWorkspaceIsUnchanged(t *testing.T) {
	f := newKeepFixture(t)
	ctx := context.Background()
	now := time.Now()
	if err := f.handler.store.CreateSession(ctx, &session.Session{ID: "sess-plain", Title: "Plain", AgentName: "A", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/sessions/sess-plain", nil)
	w := httptest.NewRecorder()
	f.handler.HandleSessions(w, req)
	var decoded map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &decoded); err != nil {
		t.Fatal(err)
	}
	if _, ok := decoded["reply_notes"]; ok || decoded["id"] != "sess-plain" {
		t.Fatalf("plain session read = %v", decoded)
	}
}

// The session read carries what each record says happened, Undo while the
// change stands, and the conversation's note (conversation-note FR7, FR12,
// FR20); a keep names the new conversation's note (FR23).
func TestSessionRead_CarriesKindsUndoAndTheConversationsNote(t *testing.T) {
	f := newKeepFixture(t)
	ctx := context.Background()
	marks := f.handler.store.(session.ReplyMarkStore)
	now := time.Now()
	menu := &session.WorkspaceNote{ID: "note-menu", WorkspaceID: "ws-duck", Name: "Duck dinner for four", Content: "Menu and ratios", CreatedAt: now, UpdatedAt: now}
	if err := f.handler.store.CreateNote(ctx, menu); err != nil {
		t.Fatal(err)
	}
	kept, wrote := session.NoteVersion{Name: "Duck dinner for four", Content: "Menu"}, session.VersionOf(menu)
	if err := marks.RecordReplyNote(ctx, session.ReplyNoteChange{OperationID: "turn:reply:menu", MessageID: f.reply.ID, WorkspaceID: "ws-duck", NoteID: menu.ID, Kind: session.ReplyNoteUpdated, Kept: &kept, Wrote: &wrote}); err != nil {
		t.Fatal(err)
	}
	read := f.sessionRead(t)
	records, _ := read["reply_notes"].([]any)
	if len(records) != 1 {
		t.Fatalf("reply_notes = %v", read["reply_notes"])
	}
	record := records[0].(map[string]any)
	if record["kind"] != "updated" || record["undo"] != true || record["name"] != "Duck dinner for four" {
		t.Fatalf("record = %v", record)
	}
	conversation, _ := read["conversation_note"].(map[string]any)
	if conversation["note_id"] != "note-menu" || conversation["name"] != "Duck dinner for four" || conversation["href"] != "/notes/note-menu" {
		t.Fatalf("conversation_note = %v", read["conversation_note"])
	}

	// Edited on its page: the record stays, Undo goes.
	menu.Content = "Menu, ratios and my own edit"
	if err := f.handler.store.UpdateNote(ctx, menu); err != nil {
		t.Fatal(err)
	}
	record = f.sessionRead(t)["reply_notes"].([]any)[0].(map[string]any)
	if _, ok := record["undo"]; ok || record["kind"] != "updated" {
		t.Fatalf("record after an edit = %v", record)
	}

	// Another reply turned into a new note: that note is the conversation's.
	second := &session.Message{Role: session.RoleAssistant, Content: "Rice on the side."}
	if err := f.handler.store.AddMessage(ctx, "sess-duck", second); err != nil {
		t.Fatal(err)
	}
	status, body := f.keep(t, "sess-duck", map[string]string{"message_id": second.ID, "name": "Rice", "operation_id": "op-rice"})
	if status != http.StatusCreated || receiptOf(t, body)["kind"] != "turned" {
		t.Fatalf("keep: %d %v", status, body)
	}
	if conversation, _ := body["conversation_note"].(map[string]any); conversation["name"] != "Rice" {
		t.Fatalf("keep's conversation_note = %v", body["conversation_note"])
	}
}
