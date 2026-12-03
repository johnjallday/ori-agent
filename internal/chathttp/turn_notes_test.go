package chathttp

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/openai/openai-go/v3"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/session"
)

// turnNotesFixture is a drawer turn with the entry agent: a workspace note
// that exists, and a provider whose saves are recorded on the turn.
type turnNotesFixture struct {
	ctx   context.Context
	h     *Handler
	store session.HybridStore
	p     *WorkspaceToolProvider
	turn  *chatTurnRecord
	ws    string
}

func newTurnNotesFixture(t *testing.T) *turnNotesFixture {
	t.Helper()
	f := newReplyOfferFixture(t)
	if !f.attach() {
		t.Fatal("the drawer turn was not attached")
	}
	ctx := f.r.Context()
	now := time.Now()
	if err := f.h.sessionStore.CreateNote(ctx, &session.WorkspaceNote{ID: "note-stock", WorkspaceID: f.ws.ID, Name: "Stock", Content: "Duck stock.", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	return &turnNotesFixture{ctx: ctx, h: f.h, store: f.h.sessionStore, p: f.ag.WorkspaceTools, turn: chatTurnOf(ctx), ws: f.ws.ID}
}

func (f *turnNotesFixture) save(t *testing.T, args string) map[string]any {
	t.Helper()
	out, err := f.p.saveNoteTool().Call(f.ctx, args)
	if err != nil {
		t.Fatalf("save %s: %v", args, err)
	}
	var result map[string]any
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	return result
}

func TestTurnNotes_ATurnsSavesRideOnItsReplyInTheOrderSaved(t *testing.T) {
	f := newTurnNotesFixture(t)
	created := f.save(t, `{"name":"Duck dinner for four","content":"## Menu\n- Duck breast"}`)
	menuID := created["id"].(string)
	f.save(t, `{"note_id":"note-stock","content":"Duck stock, first pass."}`)
	// Created then changed in the same turn: still "Saved as a note".
	f.save(t, `{"note_id":"`+menuID+`","content":"## Menu\n- Duck breast\n- Rice"}`)
	// Changed twice: still one "Updated", whose Undo goes back before the first.
	f.save(t, `{"note_id":"note-stock","name":"Duck stock","content":"Duck stock with dashi."}`)

	f.h.storeMessageInSession(f.ctx, "sess-manager", "user", "Refine the course")
	f.h.storeMessageInSession(f.ctx, "sess-manager", "assistant", "Here is the menu.")
	payload := attachReplyRecord(f.ctx, map[string]any{"response": "Here is the menu."})
	replyID, _ := payload["message_id"].(string)
	records, ok := payload["reply_notes"].([]replyNoteRecordView)
	if replyID == "" || !ok || len(records) != 2 {
		t.Fatalf("payload = %#v", payload)
	}
	if records[0].NoteID != menuID || records[0].Kind != session.ReplyNoteSaved || records[0].Undo || records[0].MessageID != replyID || records[0].Href != "/notes/"+menuID {
		t.Fatalf("first record = %+v", records[0])
	}
	if records[1].NoteID != "note-stock" || records[1].Kind != session.ReplyNoteUpdated || !records[1].Undo || records[1].Name != "Duck stock" {
		t.Fatalf("second record = %+v", records[1])
	}
	if conversation, _ := payload["conversation_note"].(*replyNoteRecordView); conversation == nil || conversation.NoteID != "note-stock" {
		t.Fatalf("conversation note = %#v", payload["conversation_note"])
	}
	undo, err := f.store.(session.ReplyMarkStore).NoteUndo(context.Background(), "note-stock")
	if err != nil || undo == nil || undo.MessageID != replyID || undo.Kept != (session.NoteVersion{Name: "Stock", Content: "Duck stock."}) ||
		undo.Wrote != (session.NoteVersion{Name: "Duck stock", Content: "Duck stock with dashi."}) {
		t.Fatalf("kept copy = %+v, %v", undo, err)
	}
	// Nothing waits for a second reply.
	if notes := f.turn.takeNotes(); len(notes) != 0 {
		t.Fatalf("records left on the turn: %+v", notes)
	}
}

func TestTurnNotes_OnlyASuccessfulSaveInTheDrawerTurnIsRecorded(t *testing.T) {
	f := newTurnNotesFixture(t)
	// A refused call records nothing.
	if _, err := f.p.saveNoteTool().Call(f.ctx, `{"note_id":"no-such-note","content":"x"}`); err == nil {
		t.Fatal("a missing note was saved")
	}
	if notes := f.turn.takeNotes(); len(notes) != 0 {
		t.Fatalf("a refused call was recorded: %+v", notes)
	}
	// A reply that claims a save with no call shows no link (FR2).
	f.h.storeMessageInSession(f.ctx, "sess-manager", "assistant", "Saved as **Duck dinner for four**.")
	if got := attachReplyRecord(f.ctx, map[string]any{}); got["reply_notes"] != nil || got["message_id"] == nil {
		t.Fatalf("payload = %v", got)
	}

	// A provider without the drawer's slot (a ticket, a task run) records nothing.
	other := NewWorkspaceToolProvider(f.store, nil, f.ws)
	if other.panelTurn() != nil {
		t.Fatal("a provider without the slot has a turn")
	}
	if _, err := other.saveNoteTool().Call(f.ctx, `{"name":"Ticket note","content":"x"}`); err != nil {
		t.Fatal(err)
	}
	f.p.SetTaskID("ticket-1")
	if f.p.panelTurn() != nil {
		t.Fatal("a ticket's chat records saves")
	}
	f.p.SetTaskID("")
	if notes := f.turn.takeNotes(); len(notes) != 0 {
		t.Fatalf("saves outside the drawer turn were recorded: %+v", notes)
	}
}

func TestTurnNotes_ATurnThatStoresNoReplyRecordsNothing(t *testing.T) {
	f := newTurnNotesFixture(t)
	created := f.save(t, `{"name":"Duck dinner for four","content":"Menu"}`)
	// The turn ends without a stored reply: the note stays, with no record.
	if _, err := f.store.GetNote(context.Background(), created["id"].(string)); err != nil {
		t.Fatalf("the note is gone: %v", err)
	}
	kept, err := f.store.(session.ReplyMarkStore).KeptReplyNotes(context.Background(), "sess-manager")
	if err != nil || len(kept) != 0 {
		t.Fatalf("records = %+v, %v", kept, err)
	}
}

// A typed "save that as a note" puts its receipt on the reply it saved, as if
// that reply's button had been pressed (FR9).
func TestTurnNotes_ATypedSaveLeavesItsReceiptOnTheReplyItSaved(t *testing.T) {
	for _, tc := range []struct {
		name, ask, wantKind string
	}{
		{"save", "save that as a note", session.ReplyNoteTurned},
		{"add", "add it to the note", session.ReplyNoteAdded},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newTurnNotesFixture(t)
			const answer = "Use one part dashi to two parts duck stock."
			f.h.storeMessageInSession(context.Background(), "sess-manager", "user", "Should I mix dashi with duck stock?")
			f.h.storeMessageInSession(context.Background(), "sess-manager", "assistant", answer)
			source := latestMessageID(t, f, session.RoleAssistant)
			f.h.storeMessageInSession(f.ctx, "sess-manager", "user", tc.ask)
			ag := &resolvedChatAgent{Agent: &agent.Agent{Messages: []openai.ChatCompletionMessageParamUnion{openai.AssistantMessage(answer)}}, WorkspaceTools: f.p}
			rec := httptest.NewRecorder()
			if !f.h.maybeHandleWorkspaceSaveNoteWithoutModel(rec, ag, "Duck Course Manager", tc.ask, f.ctx, "sess-manager", nil) {
				t.Fatal("the typed save was not handled")
			}
			kept, err := f.store.(session.ReplyMarkStore).KeptReplyNotes(context.Background(), "sess-manager")
			if err != nil || len(kept) != 1 || kept[0].MessageID != source || kept[0].Kind != tc.wantKind {
				t.Fatalf("records = %+v, %v (source %s)", kept, err, source)
			}
			if tc.wantKind == session.ReplyNoteAdded && !kept[0].Undo {
				t.Fatal("a typed add has no Undo")
			}
			var payload struct {
				MessageID  string                `json:"message_id"`
				ReplyNotes []replyNoteRecordView `json:"reply_notes"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
				t.Fatal(err)
			}
			if payload.MessageID == "" || payload.MessageID == source || len(payload.ReplyNotes) != 1 || payload.ReplyNotes[0].MessageID != source {
				t.Fatalf("payload = %s", rec.Body.String())
			}
		})
	}
}

func TestTurnNotes_ATypedSaveFromAReplyItCannotPlaceGoesOnItsOwnReply(t *testing.T) {
	f := newTurnNotesFixture(t)
	f.h.storeMessageInSession(context.Background(), "sess-manager", "assistant", "A stored reply.")
	f.h.storeMessageInSession(f.ctx, "sess-manager", "user", "save that as a note")
	// The history the host saved from is not this conversation's latest reply.
	ag := &resolvedChatAgent{Agent: &agent.Agent{Messages: []openai.ChatCompletionMessageParamUnion{openai.AssistantMessage("Something else entirely.")}}, WorkspaceTools: f.p}
	rec := httptest.NewRecorder()
	if !f.h.maybeHandleWorkspaceSaveNoteWithoutModel(rec, ag, "Duck Course Manager", "save that as a note", f.ctx, "sess-manager", nil) {
		t.Fatal("not handled")
	}
	confirming := latestMessageID(t, f, session.RoleAssistant)
	kept, err := f.store.(session.ReplyMarkStore).KeptReplyNotes(context.Background(), "sess-manager")
	if err != nil || len(kept) != 1 || kept[0].MessageID != confirming || kept[0].Kind != session.ReplyNoteSaved {
		t.Fatalf("records = %+v, %v (confirming %s)", kept, err, confirming)
	}
}

func latestMessageID(t *testing.T, f *turnNotesFixture, role session.MessageRole) string {
	t.Helper()
	messages, err := f.store.GetMessages(context.Background(), "sess-manager")
	if err != nil {
		t.Fatal(err)
	}
	for i := len(messages) - 1; i >= 0; i-- {
		if messages[i].Role == role {
			return messages[i].ID
		}
	}
	t.Fatalf("no %s message", role)
	return ""
}
