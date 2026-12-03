package session

import (
	"context"
	"errors"
	"testing"
	"time"
)

// replyMarksFixture is one workspace conversation: the owner's message and the
// entry agent's reply, plus a note the reply could be kept as.
func replyMarksFixture(t *testing.T) (HybridStore, ReplyMarkStore, *Message, *WorkspaceNote) {
	t.Helper()
	store, _ := setupHybridStore(t, 10)
	marks, ok := store.(ReplyMarkStore)
	if !ok {
		t.Fatal("the hybrid store does not keep reply records")
	}
	ctx := context.Background()
	now := time.Now()
	if err := store.CreateWorkspace(ctx, &Workspace{ID: "ws-duck", Name: "Duck Course", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	if err := store.CreateSession(ctx, &Session{ID: "sess-1", Title: "Menu", AgentName: "Duck Course Manager", FolderID: "ws-duck", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	if err := store.AddMessage(ctx, "sess-1", &Message{Role: RoleUser, Content: "How does this look?"}); err != nil {
		t.Fatal(err)
	}
	reply := &Message{Role: RoleAssistant, Content: "| Course |\n|---|\n| **Main** |"}
	if err := store.AddMessage(ctx, "sess-1", reply); err != nil {
		t.Fatal(err)
	}
	note := &WorkspaceNote{ID: ReplyNoteID("sess-1", reply.ID, "op-1"), WorkspaceID: "ws-duck", Name: "Menu", Content: reply.Content, CreatedAt: now, UpdatedAt: now}
	if err := store.CreateNote(ctx, note); err != nil {
		t.Fatal(err)
	}
	return store, marks, reply, note
}

func TestReplyNoteID_IsOneIDPerSave(t *testing.T) {
	first := ReplyNoteID("s", "m", "op")
	if first != ReplyNoteID(" s ", "m", "op ") {
		t.Fatal("the same save must derive the same note id")
	}
	for _, other := range []string{ReplyNoteID("s", "m", "op2"), ReplyNoteID("s", "m2", "op"), ReplyNoteID("s2", "m", "op"), ReplyNoteID("sm", "", "op")} {
		if other == first {
			t.Fatalf("a different save derived the same id %s", other)
		}
	}
}

func TestReplyMarks_KeptReplyShowsTheNotesCurrentNameUntilTheNoteIsDeleted(t *testing.T) {
	store, marks, reply, note := replyMarksFixture(t)
	ctx := context.Background()
	if kept, err := marks.KeptReplyNotes(ctx, "sess-1"); err != nil || len(kept) != 0 {
		t.Fatalf("before Keep: %+v %v", kept, err)
	}
	for i := 0; i < 2; i++ { // the same save twice is one link
		if err := marks.LinkReplyNote(ctx, "op-1", reply.ID, "ws-duck", note.ID); err != nil {
			t.Fatal(err)
		}
	}
	kept, err := marks.KeptReplyNotes(ctx, "sess-1")
	if err != nil || len(kept) != 1 || kept[0] != (ReplyNote{MessageID: reply.ID, NoteID: note.ID, NoteName: "Menu", Kind: ReplyNoteTurned}) {
		t.Fatalf("kept = %+v, %v", kept, err)
	}

	// Renamed elsewhere: the receipt shows the new name (FR26).
	note.Name = "Duck dinner menu"
	if err := store.UpdateNote(ctx, note); err != nil {
		t.Fatal(err)
	}
	if one, err := marks.KeptReplyNote(ctx, reply.ID); err != nil || one == nil || one.NoteName != "Duck dinner menu" {
		t.Fatalf("after rename: %+v %v", one, err)
	}

	// Deleted elsewhere: the reply is keepable again.
	if err := store.DeleteNote(ctx, note.ID); err != nil {
		t.Fatal(err)
	}
	if kept, err := marks.KeptReplyNotes(ctx, "sess-1"); err != nil || len(kept) != 0 {
		t.Fatalf("after delete: %+v %v", kept, err)
	}
	if one, err := marks.KeptReplyNote(ctx, reply.ID); err != nil || one != nil {
		t.Fatalf("after delete: %+v %v", one, err)
	}
}

func TestReplyMarks_AnOfferShowsOnlyWhileItsReplyIsTheLatestAndUndismissed(t *testing.T) {
	store, marks, reply, _ := replyMarksFixture(t)
	ctx := context.Background()
	offer := ReplyOffer{MessageID: reply.ID, Question: "Want the list?", Reply: "Make a shopping list for four from this menu"}
	if err := marks.SaveReplyOffer(ctx, offer); err != nil {
		t.Fatal(err)
	}
	if err := marks.SaveReplyOffer(ctx, ReplyOffer{MessageID: reply.ID, Reply: "Another"}); !errors.Is(err, ErrReplyOfferExists) {
		t.Fatalf("second offer on one reply: %v", err)
	}
	open, err := marks.OpenReplyOffer(ctx, "sess-1")
	if err != nil || open == nil || open.Reply != offer.Reply || open.Question != offer.Question || open.MessageID != reply.ID {
		t.Fatalf("open offer = %+v, %v", open, err)
	}

	// A host-written system row after the reply does not withdraw it.
	if err := store.AddMessage(ctx, "sess-1", &Message{Role: RoleSystem, Content: "context"}); err != nil {
		t.Fatal(err)
	}
	if open, _ := marks.OpenReplyOffer(ctx, "sess-1"); open == nil {
		t.Fatal("a system row withdrew the offer")
	}

	// "Not now" in another conversation changes nothing; in this one it sticks.
	if dismissed, err := marks.DismissReplyOffer(ctx, "other-session", reply.ID); err != nil || dismissed {
		t.Fatalf("dismissed from another session: %v %v", dismissed, err)
	}
	if dismissed, err := marks.DismissReplyOffer(ctx, "sess-1", reply.ID); err != nil || !dismissed {
		t.Fatalf("dismiss: %v %v", dismissed, err)
	}
	if open, _ := marks.OpenReplyOffer(ctx, "sess-1"); open != nil {
		t.Fatalf("a dismissed offer came back: %+v", open)
	}
}

func TestReplyMarks_TheOwnersNextMessageWithdrawsTheOffer(t *testing.T) {
	store, marks, reply, _ := replyMarksFixture(t)
	ctx := context.Background()
	if err := marks.SaveReplyOffer(ctx, ReplyOffer{MessageID: reply.ID, Reply: "Make a shopping list"}); err != nil {
		t.Fatal(err)
	}
	if err := store.AddMessage(ctx, "sess-1", &Message{Role: RoleUser, Content: "Make a shopping list"}); err != nil {
		t.Fatal(err)
	}
	if open, err := marks.OpenReplyOffer(ctx, "sess-1"); err != nil || open != nil {
		t.Fatalf("offer after the owner's next message: %+v %v", open, err)
	}
	// A later reply without an offer shows none either.
	if err := store.AddMessage(ctx, "sess-1", &Message{Role: RoleAssistant, Content: "Here is the list."}); err != nil {
		t.Fatal(err)
	}
	if open, err := marks.OpenReplyOffer(ctx, "sess-1"); err != nil || open != nil {
		t.Fatalf("an older offer came back: %+v %v", open, err)
	}
}

func TestReplyMarks_GoWithTheirConversation(t *testing.T) {
	store, marks, reply, note := replyMarksFixture(t)
	ctx := context.Background()
	if err := marks.LinkReplyNote(ctx, "op-1", reply.ID, "ws-duck", note.ID); err != nil {
		t.Fatal(err)
	}
	if err := marks.SaveReplyOffer(ctx, ReplyOffer{MessageID: reply.ID, Reply: "Next"}); err != nil {
		t.Fatal(err)
	}
	if err := store.DeleteSession(ctx, "sess-1"); err != nil {
		t.Fatal(err)
	}
	if one, err := marks.KeptReplyNote(ctx, reply.ID); err != nil || one != nil {
		t.Fatalf("link outlived its conversation: %+v %v", one, err)
	}
	if open, err := marks.OpenReplyOffer(ctx, "sess-1"); err != nil || open != nil {
		t.Fatalf("offer outlived its conversation: %+v %v", open, err)
	}
	// The note itself is the owner's and stays.
	if kept, err := store.GetNote(ctx, note.ID); err != nil || kept == nil {
		t.Fatalf("the note went with the conversation: %v", err)
	}
}
