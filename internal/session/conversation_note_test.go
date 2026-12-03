package session

import (
	"context"
	"testing"
	"time"
)

// conversationNoteFixture adds a second reply and a second note to the
// reply-marks fixture: turn 1 saved "Menu", turn 2 is about the stock.
func conversationNoteFixture(t *testing.T) (HybridStore, ReplyMarkStore, *Message, *Message, *WorkspaceNote, *WorkspaceNote) {
	t.Helper()
	store, marks, first, menu := replyMarksFixture(t)
	ctx := context.Background()
	if err := store.AddMessage(ctx, "sess-1", &Message{Role: RoleUser, Content: "Should I mix dashi with duck stock?"}); err != nil {
		t.Fatal(err)
	}
	second := &Message{Role: RoleAssistant, Content: "Yes: one part dashi to two parts duck stock."}
	if err := store.AddMessage(ctx, "sess-1", second); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	stock := &WorkspaceNote{ID: "note-stock", WorkspaceID: "ws-duck", Name: "Stock", Content: "Duck stock.", CreatedAt: now, UpdatedAt: now}
	if err := store.CreateNote(ctx, stock); err != nil {
		t.Fatal(err)
	}
	return store, marks, first, second, menu, stock
}

func TestSameNoteVersion_IgnoresOnlyWhatTheFileImportChanges(t *testing.T) {
	wrote := NoteVersion{Name: "Duck dinner for four", Content: "## Menu\n\n- Duck breast\n"}
	for name, now := range map[string]NoteVersion{
		"identical":                {Name: "Duck dinner for four", Content: "## Menu\n\n- Duck breast\n"},
		"trailing break dropped":   {Name: "Duck dinner for four", Content: "## Menu\n\n- Duck breast"},
		"trailing breaks added":    {Name: "Duck dinner for four", Content: "## Menu\n\n- Duck breast\n\n"},
		"Windows line ends":        {Name: "Duck dinner for four", Content: "## Menu\r\n\r\n- Duck breast\r\n"},
		"leading break dropped":    {Name: " Duck dinner for four ", Content: "\n## Menu\n\n- Duck breast"},
		"name trimmed from a file": {Name: "Duck dinner for four  ", Content: "## Menu\n\n- Duck breast"},
	} {
		if !SameNoteVersion(now, wrote) {
			t.Errorf("%s: counted as a change", name)
		}
	}
	for name, now := range map[string]NoteVersion{
		"renamed":           {Name: "Duck dinner", Content: wrote.Content},
		"a word changed":    {Name: wrote.Name, Content: "## Menu\n\n- Duck legs\n"},
		"a line added":      {Name: wrote.Name, Content: "## Menu\n\n- Duck breast\n- Rice\n"},
		"inner space added": {Name: wrote.Name, Content: "## Menu\n\n\n- Duck breast\n"},
	} {
		if SameNoteVersion(now, wrote) {
			t.Errorf("%s: not counted as a change", name)
		}
	}
}

func TestReplyMarks_ARepliesNotesAreListedWithWhatHappenedInTheOrderSaved(t *testing.T) {
	_, marks, first, second, menu, stock := conversationNoteFixture(t)
	ctx := context.Background()
	if err := marks.RecordReplyNote(ctx, ReplyNoteChange{OperationID: "turn:1:menu", MessageID: first.ID, WorkspaceID: "ws-duck", NoteID: menu.ID, Kind: ReplyNoteSaved}); err != nil {
		t.Fatal(err)
	}
	// Turn 2 changed the stock note, then the menu.
	for _, change := range []ReplyNoteChange{
		{OperationID: "turn:2:stock", MessageID: second.ID, WorkspaceID: "ws-duck", NoteID: stock.ID, Kind: ReplyNoteUpdated,
			Kept: &NoteVersion{Name: "Stock", Content: "Old"}, Wrote: &NoteVersion{Name: "Stock", Content: "Duck stock."}},
		{OperationID: "turn:2:menu", MessageID: second.ID, WorkspaceID: "ws-duck", NoteID: menu.ID, Kind: ReplyNoteUpdated,
			Kept: &NoteVersion{Name: "Menu", Content: "Old menu"}, Wrote: &NoteVersion{Name: "Menu", Content: menu.Content}},
	} {
		if err := marks.RecordReplyNote(ctx, change); err != nil {
			t.Fatal(err)
		}
	}
	kept, err := marks.KeptReplyNotes(ctx, "sess-1")
	if err != nil || len(kept) != 3 {
		t.Fatalf("kept = %+v, %v", kept, err)
	}
	want := []ReplyNote{
		{MessageID: first.ID, NoteID: menu.ID, NoteName: "Menu", Kind: ReplyNoteSaved},
		{MessageID: second.ID, NoteID: stock.ID, NoteName: "Stock", Kind: ReplyNoteUpdated, Undo: true},
		{MessageID: second.ID, NoteID: menu.ID, NoteName: "Menu", Kind: ReplyNoteUpdated, Undo: true},
	}
	for i := range want {
		if kept[i] != want[i] {
			t.Fatalf("record %d = %+v, want %+v", i, kept[i], want[i])
		}
	}
	// The conversation's note is the one changed most recently.
	if note, err := marks.ConversationNote(ctx, "sess-1"); err != nil || note == nil || note.NoteID != menu.ID {
		t.Fatalf("conversation note = %+v, %v", note, err)
	}
}

func TestReplyMarks_TheConversationsNoteIsTheLatestThatStillExistsInTheWorkspace(t *testing.T) {
	store, marks, first, second, menu, stock := conversationNoteFixture(t)
	ctx := context.Background()
	if note, err := marks.ConversationNote(ctx, "sess-1"); err != nil || note != nil {
		t.Fatalf("a conversation with no record has a note: %+v %v", note, err)
	}
	// "Add to" on the EARLIER reply is still the most recent record.
	if err := marks.RecordReplyNote(ctx, ReplyNoteChange{OperationID: "op-stock", MessageID: second.ID, WorkspaceID: "ws-duck", NoteID: stock.ID, Kind: ReplyNoteTurned}); err != nil {
		t.Fatal(err)
	}
	if err := marks.RecordReplyNote(ctx, ReplyNoteChange{OperationID: "op-menu", MessageID: first.ID, WorkspaceID: "ws-duck", NoteID: menu.ID, Kind: ReplyNoteAdded}); err != nil {
		t.Fatal(err)
	}
	if note, _ := marks.ConversationNote(ctx, "sess-1"); note == nil || note.NoteID != menu.ID {
		t.Fatalf("conversation note = %+v, want the menu", note)
	}
	// Moved to another workspace: no longer this conversation's note.
	now := time.Now()
	if err := store.CreateWorkspace(ctx, &Workspace{ID: "ws-other", Name: "Other", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	menu.WorkspaceID = "ws-other"
	if err := store.UpdateNote(ctx, menu); err != nil {
		t.Fatal(err)
	}
	if note, _ := marks.ConversationNote(ctx, "sess-1"); note == nil || note.NoteID != stock.ID {
		t.Fatalf("after the move: %+v, want the stock note", note)
	}
	// Deleted: none is left.
	if err := store.DeleteNote(ctx, stock.ID); err != nil {
		t.Fatal(err)
	}
	if note, _ := marks.ConversationNote(ctx, "sess-1"); note != nil {
		t.Fatalf("after the delete: %+v", note)
	}
	if note, err := marks.ConversationNote(ctx, "other-session"); err != nil || note != nil {
		t.Fatalf("another conversation: %+v %v", note, err)
	}
}

func TestReplyMarks_UndoIsOfferedOnlyForTheNotesLatestChangeWhileItStands(t *testing.T) {
	store, marks, first, second, menu, _ := conversationNoteFixture(t)
	ctx := context.Background()
	original := VersionOf(menu)
	change := func(op string, reply *Message, content string, at time.Time) {
		t.Helper()
		kept := VersionOf(menu)
		menu.Content = content
		if err := store.UpdateNote(ctx, menu); err != nil {
			t.Fatal(err)
		}
		wrote := VersionOf(menu)
		if err := marks.RecordReplyNote(ctx, ReplyNoteChange{OperationID: op, MessageID: reply.ID, WorkspaceID: "ws-duck", NoteID: menu.ID, Kind: ReplyNoteUpdated, Kept: &kept, Wrote: &wrote, ChangedAt: at}); err != nil {
			t.Fatal(err)
		}
	}
	undoOf := func(reply *Message) bool {
		t.Helper()
		kept, err := marks.KeptReplyNotes(ctx, "sess-1")
		if err != nil {
			t.Fatal(err)
		}
		for _, note := range kept {
			if note.MessageID == reply.ID && note.NoteID == menu.ID {
				return note.Undo
			}
		}
		t.Fatalf("no record for %s", reply.ID)
		return false
	}
	start := time.Now()
	change("op-1", first, "Menu with ratios", start)
	if !undoOf(first) {
		t.Fatal("the latest change has no Undo")
	}
	// A later change takes Undo to its own reply; one kept copy per note.
	change("op-2", second, "Menu with ratios and rice", start.Add(time.Second))
	if undoOf(first) || !undoOf(second) {
		t.Fatalf("undo: first %v, second %v", undoOf(first), undoOf(second))
	}
	undo, err := marks.NoteUndo(ctx, menu.ID)
	if err != nil || undo == nil || undo.MessageID != second.ID || undo.Kept.Content != "Menu with ratios" || undo.Undone {
		t.Fatalf("kept copy = %+v, %v", undo, err)
	}
	// A change recorded late but made earlier never replaces the newer copy.
	staleKept, staleWrote := original, NoteVersion{Name: "Menu", Content: "stale"}
	if err := marks.RecordReplyNote(ctx, ReplyNoteChange{OperationID: "op-late", MessageID: first.ID, WorkspaceID: "ws-duck", NoteID: menu.ID, Kind: ReplyNoteAdded, Kept: &staleKept, Wrote: &staleWrote, ChangedAt: start}); err != nil {
		t.Fatal(err)
	}
	if undo, _ := marks.NoteUndo(ctx, menu.ID); undo == nil || undo.MessageID != second.ID {
		t.Fatalf("an older change replaced the kept copy: %+v", undo)
	}
	// Edited elsewhere: no Undo.
	menu.Content = "Menu with ratios and rice, edited"
	if err := store.UpdateNote(ctx, menu); err != nil {
		t.Fatal(err)
	}
	if undoOf(second) {
		t.Fatal("Undo is still offered after an edit")
	}
	// Repeating an operation after Undo was used never brings it back.
	menu.Content = "Menu with ratios and rice"
	if err := store.UpdateNote(ctx, menu); err != nil {
		t.Fatal(err)
	}
	if done, err := marks.FinishNoteUndo(ctx, menu.ID, second.ID); err != nil || !done {
		t.Fatalf("finish undo: %v %v", done, err)
	}
	if done, err := marks.FinishNoteUndo(ctx, menu.ID, second.ID); err != nil || done {
		t.Fatalf("finish undo twice: %v %v", done, err)
	}
	if one, _ := marks.ReplyNoteByOperation(ctx, "op-2"); one != nil {
		t.Fatalf("the undone reply still has its record: %+v", one)
	}
	kept, wrote := VersionOf(menu), VersionOf(menu)
	if err := marks.RecordReplyNote(ctx, ReplyNoteChange{OperationID: "op-1", MessageID: first.ID, WorkspaceID: "ws-duck", NoteID: menu.ID, Kind: ReplyNoteUpdated, Kept: &kept, Wrote: &wrote, ChangedAt: start.Add(time.Hour)}); err != nil {
		t.Fatal(err)
	}
	if undo, _ := marks.NoteUndo(ctx, menu.ID); undo == nil || !undo.Undone || undo.MessageID != second.ID {
		t.Fatalf("a repeated operation changed the kept copy: %+v", undo)
	}
	// The kept copy goes with its note.
	if err := store.DeleteNote(ctx, menu.ID); err != nil {
		t.Fatal(err)
	}
	if undo, err := marks.NoteUndo(ctx, menu.ID); err != nil || undo != nil {
		t.Fatalf("kept copy outlived its note: %+v %v", undo, err)
	}
}
