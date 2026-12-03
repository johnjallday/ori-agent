package sessionhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/session"
)

// addFixture is a conversation whose first reply saved "Duck dinner for four"
// (the conversation's note) and whose second reply, about the stock, has no
// record yet.
type addFixture struct {
	keepFixture
	second *session.Message
	note   *session.WorkspaceNote
	model  *fakeReplyNoteModel
}

const (
	addNoteContent = "## Menu\n\n- Duck breast with cherry sauce\n\n## Timeline\n\n- Friday: dessert"
	addMerged      = "## Menu\n\n- Duck breast with cherry sauce\n\n## Sauce\n\n- 3 parts duck stock to 1 part kombu dashi\n\n## Timeline\n\n- Friday: dessert"
	// addEdits is the agent's answer that turns addNoteContent into addMerged.
	addEdits = "@@ after 4\n## Sauce\n\n- 3 parts duck stock to 1 part kombu dashi"
)

func newAddFixture(t *testing.T) addFixture {
	t.Helper()
	f := newKeepFixture(t)
	ctx := context.Background()
	now := time.Now()
	note := &session.WorkspaceNote{ID: "note-menu", WorkspaceID: "ws-duck", Name: "Duck dinner for four", Content: addNoteContent, CreatedAt: now, UpdatedAt: now}
	if err := f.handler.store.CreateNote(ctx, note); err != nil {
		t.Fatal(err)
	}
	marks := f.handler.store.(session.ReplyMarkStore)
	if err := marks.RecordReplyNote(ctx, session.ReplyNoteChange{OperationID: "turn:first", MessageID: f.reply.ID, WorkspaceID: "ws-duck", NoteID: note.ID, Kind: session.ReplyNoteSaved}); err != nil {
		t.Fatal(err)
	}
	for _, m := range []*session.Message{
		{Role: session.RoleUser, Content: "should I mix dashi stock with duck stock?"},
		{Role: session.RoleAssistant, Content: "Yes. Use 3 parts duck stock to 1 part kombu dashi. Want me to add it to the note?"},
	} {
		if err := f.handler.store.AddMessage(ctx, "sess-duck", m); err != nil {
			t.Fatal(err)
		}
	}
	messages, err := f.handler.store.GetMessages(ctx, "sess-duck")
	if err != nil {
		t.Fatal(err)
	}
	second := &messages[len(messages)-1]
	model := &fakeReplyNoteModel{reply: "Here are the edits:\n```\n" + addEdits + "\n```"}
	f.handler.SetReplyNoteModel(model.resolve)
	return addFixture{keepFixture: f, second: second, note: note, model: model}
}

func (f addFixture) add(t *testing.T, body map[string]string) (int, map[string]any) {
	t.Helper()
	raw, _ := json.Marshal(body)
	req := httptest.NewRequest(http.MethodPost, "/api/sessions/sess-duck/reply-notes/add", bytes.NewReader(raw))
	w := httptest.NewRecorder()
	f.handler.HandleSessions(w, req)
	var decoded map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &decoded)
	return w.Code, decoded
}

func (f addFixture) request(op string) map[string]string {
	return map[string]string{"message_id": f.second.ID, "note_id": f.note.ID, "operation_id": op}
}

func (f addFixture) content(t *testing.T) string {
	t.Helper()
	note, err := f.handler.store.GetNote(context.Background(), f.note.ID)
	if err != nil {
		t.Fatal(err)
	}
	return note.Content
}

func TestAddReplyToNote_TheAgentWritesTheNoteAgainAndTheHostSavesIt(t *testing.T) {
	f := newAddFixture(t)
	status, body := f.add(t, f.request("op-1"))
	if status != http.StatusOK {
		t.Fatalf("add: %d %v", status, body)
	}
	receipt := receiptOf(t, body)
	if receipt["kind"] != "added" || receipt["undo"] != true || receipt["name"] != "Duck dinner for four" || receipt["message_id"] != f.second.ID {
		t.Fatalf("receipt = %v", receipt)
	}
	// The name stays; the content is the agent's note without its title line.
	if got := f.content(t); got != addMerged {
		t.Fatalf("note = %q", got)
	}
	if notes := f.notes(t); len(notes) != 1 {
		t.Fatalf("adding made a note: %d notes", len(notes))
	}
	// One call on the conversation agent's own model, no tools (FR24, FR25).
	if f.model.calls != 1 || len(f.model.request.Tools) != 0 || f.model.agentName != "Duck Course Manager" || f.model.request.MaxTokens != replyNoteAddMaxTokens {
		t.Fatalf("model: %d calls, request %+v", f.model.calls, f.model.request)
	}
	sent := f.model.request.Messages[0].Content
	numbered := "1| ## Menu\n2| \n3| - Duck breast with cherry sauce\n4| \n5| ## Timeline\n6| \n7| - Friday: dessert\n"
	for _, want := range []string{"The note \"Duck dinner for four\" now reads, line by line:\n\n" + numbered, "The owner asked:\nshould I mix dashi stock", "Your reply:\nYes. Use 3 parts"} {
		if !strings.Contains(sent, want) {
			t.Fatalf("reference lacks %q:\n%s", want, sent)
		}
	}
	for _, want := range []string{"Answer with edits to it, not with the note.", "replace only the lines that say it, with the reply's version", "do not touch, shorten or remove anything the reply does not change", "leave out greetings", "\"@@ after N\"", "\"@@ replace A-B\""} {
		if !strings.Contains(f.model.request.SystemPrompt, want) {
			t.Fatalf("system prompt lacks %q", want)
		}
	}
	// The reply's line and the session read show "Added to" with Undo.
	if records, _ := body["reply_notes"].([]any); len(records) != 1 || records[0].(map[string]any)["undo"] != true {
		t.Fatalf("reply_notes = %v", body["reply_notes"])
	}
	if conversation, _ := body["conversation_note"].(map[string]any); conversation["note_id"] != f.note.ID {
		t.Fatalf("conversation_note = %v", body["conversation_note"])
	}

	// The same request again changes nothing and calls no model (FR29).
	status, again := f.add(t, f.request("op-1"))
	if status != http.StatusOK || receiptOf(t, again)["note_id"] != f.note.ID || f.model.calls != 1 {
		t.Fatalf("repeat: %d %v, %d calls", status, again, f.model.calls)
	}
	// A new press on a reply already added shows its receipt (FR33).
	status, pressed := f.add(t, f.request("op-2"))
	if status != http.StatusOK || receiptOf(t, pressed)["kind"] != "added" || f.model.calls != 1 {
		t.Fatalf("second press: %d %v, %d calls", status, pressed, f.model.calls)
	}

	// Undo puts the note back exactly, and then the reply can be added again.
	raw, _ := json.Marshal(map[string]string{"message_id": f.second.ID, "note_id": f.note.ID})
	w := httptest.NewRecorder()
	f.handler.HandleSessions(w, httptest.NewRequest(http.MethodPost, "/api/sessions/sess-duck/reply-notes/undo", bytes.NewReader(raw)))
	if w.Code != http.StatusOK || f.content(t) != addNoteContent {
		t.Fatalf("undo: %d %s, note %q", w.Code, w.Body.String(), f.content(t))
	}
	if status, body := f.add(t, f.request("op-3")); status != http.StatusOK || f.model.calls != 2 || f.content(t) != addMerged {
		t.Fatalf("add after undo: %d %v", status, body)
	}
}

func TestAddReplyToNote_PressesAtOnceMakeOneModelCall(t *testing.T) {
	f := newAddFixture(t)
	release := make(chan struct{})
	var calls int
	var mu sync.Mutex
	f.handler.SetReplyNoteModel(func(context.Context, string, string) (ReplyNoteChat, string, error) {
		return func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) {
			mu.Lock()
			calls++
			mu.Unlock()
			<-release
			return &llm.ChatResponse{Content: addEdits}, nil
		}, "claude-sonnet-5-5", nil
	})
	var wg sync.WaitGroup
	statuses := make([]int, 3)
	for i := range statuses {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			statuses[i], _ = f.add(t, f.request("op-same"))
		}(i)
	}
	time.Sleep(50 * time.Millisecond)
	close(release)
	wg.Wait()
	for i, status := range statuses {
		if status != http.StatusOK {
			t.Fatalf("request %d: %d", i, status)
		}
	}
	if calls != 1 || f.content(t) != addMerged {
		t.Fatalf("%d model calls, note %q", calls, f.content(t))
	}
}

func TestAddReplyToNote_ANoteChangedWhileAddingIsLeftAlone(t *testing.T) {
	f := newAddFixture(t)
	f.handler.SetReplyNoteModel(func(context.Context, string, string) (ReplyNoteChat, string, error) {
		return func(ctx context.Context, _ llm.ChatRequest) (*llm.ChatResponse, error) {
			// The owner edits the note on its page meanwhile.
			note, _ := f.handler.store.GetNote(ctx, f.note.ID)
			note.Content = "## Menu\n\n- Duck legs"
			_ = f.handler.store.UpdateNote(ctx, note)
			return &llm.ChatResponse{Content: addEdits}, nil
		}, "claude-sonnet-5-5", nil
	})
	status, body := f.add(t, f.request("op-1"))
	if status != http.StatusConflict || body["error"] != "note_changed_while_adding" || body["message"] != "The note changed while the reply was being added. Nothing was changed." {
		t.Fatalf("add: %d %v", status, body)
	}
	if got := f.content(t); got != "## Menu\n\n- Duck legs" {
		t.Fatalf("the owner's edit was overwritten: %q", got)
	}
	if kept, _ := f.handler.store.(session.ReplyMarkStore).KeptReplyNote(context.Background(), f.second.ID); kept != nil {
		t.Fatalf("a refused add left a record: %+v", kept)
	}
}

func TestAddReplyToNote_ChangesNothingWhenTheAgentCannotWriteTheNote(t *testing.T) {
	cases := map[string]func(m *fakeReplyNoteModel){
		"no model":        func(m *fakeReplyNoteModel) { m.resolveErr = errors.New("no key") },
		"a failed call":   func(m *fakeReplyNoteModel) { m.chatErr = errors.New("overloaded") },
		"an empty answer": func(m *fakeReplyNoteModel) { m.reply = "  \n# Duck dinner for four\n " },
		"cut off":         func(m *fakeReplyNoteModel) { m.finish = "max_tokens" },
		"too long":        func(m *fakeReplyNoteModel) { m.reply = strings.Repeat("x", replyNoteContentMax+1) },
	}
	for name, breakIt := range cases {
		t.Run(name, func(t *testing.T) {
			f := newAddFixture(t)
			breakIt(f.model)
			status, body := f.add(t, f.request("op-1"))
			if status < 500 || body["message"] != "The reply could not be added. Nothing was changed." {
				t.Fatalf("%d %v", status, body)
			}
			if f.content(t) != addNoteContent {
				t.Fatal("the note changed")
			}
		})
	}
}

func TestAddReplyToNote_RefusesAnythingButTheConversationsNoteAndChangesNothing(t *testing.T) {
	f := newAddFixture(t)
	ctx := context.Background()
	now := time.Now()
	if err := f.handler.store.CreateWorkspace(ctx, &session.Workspace{ID: "ws-other", Name: "Other", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	for _, note := range []*session.WorkspaceNote{
		{ID: "note-other", WorkspaceID: "ws-duck", Name: "Other", Content: "x", CreatedAt: now, UpdatedAt: now},
		{ID: "note-elsewhere", WorkspaceID: "ws-other", Name: "Elsewhere", Content: "x", CreatedAt: now, UpdatedAt: now},
	} {
		if err := f.handler.store.CreateNote(ctx, note); err != nil {
			t.Fatal(err)
		}
	}
	cases := map[string]struct {
		body   map[string]string
		status int
		code   string
	}{
		"another note in the workspace": {map[string]string{"message_id": f.second.ID, "note_id": "note-other", "operation_id": "op-a"}, http.StatusConflict, "not_conversation_note"},
		"a note in another workspace":   {map[string]string{"message_id": f.second.ID, "note_id": "note-elsewhere", "operation_id": "op-b"}, http.StatusConflict, "not_conversation_note"},
		"the owner's message":           {map[string]string{"message_id": f.asked.ID, "note_id": f.note.ID, "operation_id": "op-c"}, http.StatusUnprocessableEntity, "reply_not_keepable"},
		"a reply that is gone":          {map[string]string{"message_id": "gone", "note_id": f.note.ID, "operation_id": "op-d"}, http.StatusNotFound, "reply_missing"},
		"a reply already in a note":     {map[string]string{"message_id": f.reply.ID, "note_id": "note-other", "operation_id": "op-e"}, http.StatusConflict, "reply_kept"},
		"no operation":                  {map[string]string{"message_id": f.second.ID, "note_id": f.note.ID}, http.StatusBadRequest, "invalid_request"},
	}
	for name, tc := range cases {
		status, body := f.add(t, tc.body)
		if status != tc.status || body["error"] != tc.code {
			t.Errorf("%s: %d %v", name, status, body)
		}
	}
	if f.model.calls != 0 || f.content(t) != addNoteContent {
		t.Fatalf("a refused add reached the model (%d) or changed the note", f.model.calls)
	}
	// Too long to rewrite whole: refused before any model call (FR28).
	note, _ := f.handler.store.GetNote(ctx, f.note.ID)
	note.Content = strings.Repeat("Long line of the note.\n", replyNoteAddInputMax/20)
	if err := f.handler.store.UpdateNote(ctx, note); err != nil {
		t.Fatal(err)
	}
	if status, body := f.add(t, f.request("op-long")); status != http.StatusBadGateway || body["error"] != "add_failed" || f.model.calls != 0 {
		t.Fatalf("too long: %d %v, %d calls", status, body, f.model.calls)
	}
	// Deleted before the add: said so, and the conversation now has no note.
	if err := f.handler.store.DeleteNote(ctx, f.note.ID); err != nil {
		t.Fatal(err)
	}
	status, body := f.add(t, f.request("op-f"))
	if status != http.StatusNotFound || body["error"] != "note_missing" || body["message"] != "That note no longer exists. Nothing was changed." {
		t.Fatalf("deleted: %d %v", status, body)
	}
	if _, ok := body["conversation_note"]; ok {
		t.Fatalf("a deleted note is still the conversation's: %v", body)
	}
}

// The agent's edits are applied to the note it was given; every line no edit
// names stays exactly as it was (FR25), including CRLF line ends and lines
// that look like chat remarks.
func TestApplyNoteEdits_KeepsEveryLineTheEditsDoNotName(t *testing.T) {
	note := "## Menu\r\n- Duck breast\r\nI added the ratio to the note.\r\n\r\n## Timeline\r\n- Friday: dessert\r\nOwner edit."
	cases := map[string]string{
		// Insert under a heading; a new heading gets its blank lines.
		"@@ after 2\n- Rice on the side": "## Menu\r\n- Duck breast\r\n- Rice on the side\nI added the ratio to the note.\r\n\r\n## Timeline\r\n- Friday: dessert\r\nOwner edit.",
		"@@ after 7\n## Sauce\n- 3:1":    "## Menu\r\n- Duck breast\r\nI added the ratio to the note.\r\n\r\n## Timeline\r\n- Friday: dessert\r\nOwner edit.\n\n## Sauce\n- 3:1",
		"@@ after 0\nServes 4.":          "Serves 4.\n\n## Menu\r\n- Duck breast\r\nI added the ratio to the note.\r\n\r\n## Timeline\r\n- Friday: dessert\r\nOwner edit.",
		// The reply changes one line: only that line changes.
		"@@ replace 2\n- Duck legs": "## Menu\r\n- Duck legs\nI added the ratio to the note.\r\n\r\n## Timeline\r\n- Friday: dessert\r\nOwner edit.",
		// Two edits, a range, fenced, with words before them.
		"Edits:\n```\n@@ replace 5-6\n## Timeline\n- Thursday: dessert\n@@ after 2\n- Rice\n```": "## Menu\r\n- Duck breast\r\n- Rice\nI added the ratio to the note.\r\n\r\n## Timeline\n- Thursday: dessert\nOwner edit.",
	}
	for raw, want := range cases {
		got, err := applyNoteEdits(note, raw)
		if err != nil || got != want {
			t.Errorf("applyNoteEdits(%q) = %q, %v\nwant %q", raw, got, err, want)
		}
	}
	for name, raw := range map[string]string{
		"the whole note instead of edits": "## Menu\n- Duck breast\n- Rice",
		"nothing":                         "  ",
		"a line past the end":             "@@ after 8\n- x",
		"a replace past the end":          "@@ replace 7-8\n- x",
		"overlapping replaces":            "@@ replace 1-3\n- a\n@@ replace 3-4\n- b",
		"an insert inside a replace":      "@@ replace 2-4\n- a\n@@ after 3\n- b",
		"an empty insert":                 "@@ after 2\n\n",
		"an insert with a range":          "@@ after 2-3\n- x",
	} {
		if got, err := applyNoteEdits(note, raw); err == nil {
			t.Errorf("%s was applied: %q", name, got)
		}
	}
}
