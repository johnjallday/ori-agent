package sessionhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
)

// fakeReplyNoteModel answers a "Turn into a note" call and remembers it.
type fakeReplyNoteModel struct {
	reply       string
	finish      string
	chatErr     error
	resolveErr  error
	calls       int
	request     llm.ChatRequest
	workspaceID string
	agentName   string
}

func (m *fakeReplyNoteModel) resolve(_ context.Context, workspaceID, agentName string) (ReplyNoteChat, string, error) {
	m.workspaceID, m.agentName = workspaceID, agentName
	if m.resolveErr != nil {
		return nil, "", m.resolveErr
	}
	return func(_ context.Context, request llm.ChatRequest) (*llm.ChatResponse, error) {
		m.calls++
		m.request = request
		if m.chatErr != nil {
			return nil, m.chatErr
		}
		return &llm.ChatResponse{Content: m.reply, FinishReason: m.finish}, nil
	}, "claude-sonnet-5-5", nil
}

func (f keepFixture) draft(t *testing.T, messageID string) (int, map[string]any) {
	t.Helper()
	raw, _ := json.Marshal(map[string]string{"message_id": messageID})
	req := httptest.NewRequest(http.MethodPost, "/api/sessions/sess-duck/reply-notes/draft", bytes.NewReader(raw))
	w := httptest.NewRecorder()
	f.handler.HandleSessions(w, req)
	var decoded map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &decoded)
	return w.Code, decoded
}

func TestTurnIntoNote_TheAgentOrganizesTheReplyAndNothingIsSaved(t *testing.T) {
	f := newKeepFixture(t)
	model := &fakeReplyNoteModel{reply: "```markdown\n# Duck Course menu\n\n## Appetizer\n- Duck rillettes\n```"}
	f.handler.SetReplyNoteModel(model.resolve)

	status, body := f.draft(t, f.reply.ID)
	if status != http.StatusOK {
		t.Fatalf("status %d: %v", status, body)
	}
	draft, _ := body["draft"].(map[string]any)
	if draft["title"] != "Duck Course menu" || draft["content"] != "## Appetizer\n- Duck rillettes" || draft["message_id"] != f.reply.ID {
		t.Fatalf("draft = %v", draft)
	}
	// The conversation's own agent organizes, on its model, with no tools.
	if model.workspaceID != "ws-duck" || model.agentName != "Duck Course Manager" || model.calls != 1 {
		t.Fatalf("resolved %q/%q, %d calls", model.workspaceID, model.agentName, model.calls)
	}
	if len(model.request.Tools) != 0 || model.request.Model != "claude-sonnet-5-5" {
		t.Fatalf("request = %+v", model.request)
	}
	if !strings.Contains(model.request.SystemPrompt, "You are Duck Course Manager.") || !strings.Contains(model.request.SystemPrompt, "Keep every fact") {
		t.Fatalf("system prompt = %q", model.request.SystemPrompt)
	}
	sent := model.request.Messages[0].Content
	if !strings.HasPrefix(sent, "The owner asked:\nHow does this look?\n\nYour reply:\nThis looks like a good three-course duck dinner") {
		t.Fatalf("reference = %q", sent)
	}
	if notes := f.notes(t); len(notes) != 0 {
		t.Fatalf("organizing saved %d notes", len(notes))
	}
}

func TestTurnIntoNote_SavesTheOrganizedNoteTheOwnerConfirmed(t *testing.T) {
	f := newKeepFixture(t)
	status, body := f.keep(t, "sess-duck", map[string]string{
		"message_id": f.reply.ID, "name": "Duck Course menu", "operation_id": "op-1",
		"content": "\n## Appetizer\n- Duck rillettes\n",
	})
	if status != http.StatusCreated {
		t.Fatalf("status %d: %v", status, body)
	}
	noteID, _ := receiptOf(t, body)["note_id"].(string)
	note, err := f.handler.store.GetNote(context.Background(), noteID)
	if err != nil {
		t.Fatal(err)
	}
	if note.Name != "Duck Course menu" || note.Content != "## Appetizer\n- Duck rillettes" || note.WorkspaceID != "ws-duck" {
		t.Fatalf("note = %+v", note)
	}

	// A note too long to be one the agent wrote is refused, and nothing saved.
	status, body = f.keep(t, "sess-duck", map[string]string{
		"message_id": f.reply.ID, "name": "Long", "operation_id": "op-2",
		"content": strings.Repeat("x", replyNoteContentMax+1),
	})
	if status != http.StatusBadRequest || body["error"] != replyNoteCodeInvalid {
		t.Fatalf("too long: %d %v", status, body)
	}
	if notes := f.notes(t); len(notes) != 1 {
		t.Fatalf("notes = %d", len(notes))
	}
}

func TestTurnIntoNote_RefusesWhenTheAgentCannotOrganize(t *testing.T) {
	cases := []struct {
		name   string
		model  *fakeReplyNoteModel
		status int
		code   string
	}{
		{"no model wired", nil, http.StatusServiceUnavailable, replyNoteCodeOrganizeUnavailable},
		{"model not available", &fakeReplyNoteModel{resolveErr: errors.New("codex is not signed in")}, http.StatusServiceUnavailable, replyNoteCodeOrganizeUnavailable},
		{"model call fails", &fakeReplyNoteModel{chatErr: errors.New("overloaded")}, http.StatusBadGateway, replyNoteCodeOrganizeFailed},
		{"note cut off", &fakeReplyNoteModel{reply: "# Menu\n\n## Appet", finish: "max_tokens"}, http.StatusBadGateway, replyNoteCodeOrganizeFailed},
		{"title only", &fakeReplyNoteModel{reply: "# Menu\n\n"}, http.StatusBadGateway, replyNoteCodeOrganizeFailed},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newKeepFixture(t)
			if tc.model != nil {
				f.handler.SetReplyNoteModel(tc.model.resolve)
			}
			status, body := f.draft(t, f.reply.ID)
			if status != tc.status || body["error"] != tc.code {
				t.Fatalf("got %d %v", status, body)
			}
			if message, _ := body["message"].(string); !strings.HasSuffix(message, "Nothing was saved.") {
				t.Fatalf("message = %q", message)
			}
		})
	}

	t.Run("not a reply, or gone", func(t *testing.T) {
		f := newKeepFixture(t)
		model := &fakeReplyNoteModel{reply: "# Menu\n\nBody"}
		f.handler.SetReplyNoteModel(model.resolve)
		if status, body := f.draft(t, f.asked.ID); status != http.StatusUnprocessableEntity || body["error"] != replyNoteCodeNotKeepable {
			t.Fatalf("owner's message: %d %v", status, body)
		}
		if status, body := f.draft(t, "msg-gone"); status != http.StatusNotFound || body["error"] != replyNoteCodeReplyMissing {
			t.Fatalf("gone: %d %v", status, body)
		}
		if status, _ := f.draft(t, "../x"); status != http.StatusBadRequest {
			t.Fatalf("bad id: %d", status)
		}
		if model.calls != 0 {
			t.Fatalf("a refused request reached the model %d times", model.calls)
		}
	})
}

func TestParseReplyNoteDraft(t *testing.T) {
	long := "# " + strings.Repeat("duck ", 30)
	cases := []struct {
		name, raw, title, content string
	}{
		{"title and body", "# Duck Course menu\n\n## Appetizer\nBroth", "Duck Course menu", "## Appetizer\nBroth"},
		{"fenced whole", "```md\n# Menu\nBody\n```", "Menu", "Body"},
		{"marks in the title", "# **Duck** `course` menu. #\nBody", "Duck course menu", "Body"},
		{"no title", "## Appetizer\nBroth", "", "## Appetizer\nBroth"},
		{"not a heading", "#Menu\nBody", "", "#Menu\nBody"},
		{"inner fences kept", "```go\nx\n```\ntext\n```\ny\n```", "", "```go\nx\n```\ntext\n```\ny\n```"},
		{"long title cut at a word", long + "\nBody", strings.TrimSpace(strings.Repeat("duck ", 12)), "Body"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			title, content := parseReplyNoteDraft(tc.raw)
			if title != tc.title || content != tc.content {
				t.Fatalf("got (%q, %q), want (%q, %q)", title, content, tc.title, tc.content)
			}
		})
	}
}
