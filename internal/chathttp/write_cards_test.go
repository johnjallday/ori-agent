package chathttp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/toolapi"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type cardFixture struct {
	h        *Handler
	provider *scriptedChatProvider
	log      []string
	sid      string
	ws       string
}
type cardReply struct {
	Card     *session.WriteCard `json:"write_card"`
	Response string             `json:"response"`
}

func newCardFixture(t *testing.T, provider string, calls ...llm.ToolCall) *cardFixture {
	t.Helper()
	f := &cardFixture{ws: "w1", sid: "s1", provider: &scriptedChatProvider{name: provider, supportsTools: true, responses: []llm.ChatResponse{{ToolCalls: calls}, {Content: "Finished."}}}}
	f.h, _ = newCLIChatTestHandler(t, provider, "sonnet", f.provider)
	sessions, closeFn := setupWorkspaceToolSessionStore(t)
	t.Cleanup(closeFn)
	f.h.SetSessionStore(sessions)
	if err := sessions.CreateWorkspace(t.Context(), &session.Workspace{ID: f.ws, Name: "Example"}); err != nil {
		t.Fatal(err)
	}
	if err := sessions.CreateSession(t.Context(), &session.Session{ID: f.sid, AgentName: "cli-agent", FolderID: f.ws}); err != nil {
		t.Fatal(err)
	}
	st := workspace.NewInMemoryStore()
	if err := st.Save(&workspace.Workspace{ID: f.ws, Name: "Example", MCPBindings: []workspace.MCPBinding{{ID: "b1", ServerName: "example", Alias: "Notebook", Enabled: true, ToolOverrides: map[string]workspace.SideEffect{"list_notes": workspace.SideEffectRead}}}}); err != nil {
		t.Fatal(err)
	}
	f.h.SetWorkspaceStore(st)
	ag, _ := f.h.store.GetAgent("cli-agent")
	f.h.SetRuntimeResolver(&stubChatRuntimeResolver{resolved: &workspace.ResolvedAgentRuntime{Agent: ag, MCPServers: []string{workspace.RuntimeMCPServerName(f.ws, "example", "b1")}}})
	var tools []toolapi.Tool
	for _, name := range []string{"list_notes", "change_note", "search_notes"} {
		tools = append(tools, &nativeUtilityTool{definition: toolapi.ToolDefinition{Name: name, Description: "Example notebook tool", Parameters: map[string]any{"type": "object"}}, call: func(_ context.Context, args string) (string, error) {
			f.log = append(f.log, name+":"+args)
			if strings.Contains(args, `"fail"`) {
				return "", errors.New("notebook offline")
			}
			return "recorded", nil
		}})
	}
	f.h.SetMCPRegistry(&mockMCPRegistry{getFn: func(string) ([]toolapi.Tool, error) { return tools, nil }})
	return f
}
func (f *cardFixture) post(t *testing.T, path, sid string, body map[string]any) (cardReply, int) {
	t.Helper()
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(data))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Session-ID", sid)
	rr := httptest.NewRecorder()
	if path == "/api/chat" {
		f.h.ChatHandler(rr, req)
	} else {
		f.h.WriteCardHandler(rr, req)
	}
	var out cardReply
	if err := json.Unmarshal(rr.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out, rr.Code
}
func (f *cardFixture) ask(t *testing.T) cardReply {
	t.Helper()
	out, _ := f.post(t, "/api/chat", f.sid, map[string]any{"question": "Please use the notebook tools now.", "agent_name": "cli-agent", "route_context": map[string]string{"workspace_id": f.ws, "surface": "workspace_chat"}})
	return out
}
func (f *cardFixture) answer(t *testing.T, id, choice string) cardReply {
	t.Helper()
	out, code := f.post(t, "/api/chat/write-card", f.sid, map[string]any{"id": id, "choice": choice, "arguments": "never dispatch browser values"})
	if code != 200 {
		t.Fatalf("answer %s: %d", choice, code)
	}
	return out
}
func notebookCall(i int, name, args string) llm.ToolCall {
	return llm.ToolCall{ID: fmt.Sprint("call-", i), Name: name, Arguments: args}
}

func TestWorkspaceChatWaitsAtTheActualConnection(t *testing.T) {
	for _, tc := range []struct {
		choice, state string
		fail          bool
	}{{"confirm", "Ran", false}, {"decline", "Declined", false}, {"confirm", "Failed", true}} {
		t.Run(tc.state, func(t *testing.T) {
			middle := `{"title":"second"}`
			if tc.fail {
				middle = `{"title":"fail"}`
			}
			args := `{"title":"<demo>"}`
			f := newCardFixture(t, "claude_code", notebookCall(1, "change_note", args), notebookCall(2, "list_notes", "{}"), notebookCall(3, "change_note", middle), notebookCall(4, "change_note", `{"title":"last"}`))
			initial := f.ask(t)
			card := initial.Card
			if card == nil || card.State != "Waiting" || len(card.Calls) != 3 {
				t.Fatalf("missing ordered card: %+v", initial)
			}
			if card.Calls[0].Arguments != args || card.Calls[0].Connection != "Notebook" {
				t.Fatal(card)
			}
			if !slices.Equal(f.log, []string{"list_notes:{}"}) || len(f.provider.requests) != 1 {
				t.Fatal(f.log)
			}
			if _, code := f.post(t, "/api/chat/write-card", "other", map[string]any{"id": card.ID, "choice": "confirm"}); code != 404 {
				t.Fatalf("foreign answer: %d", code)
			}
			if out := f.answer(t, card.ID, "status"); out.Card.State != "Waiting" {
				t.Fatal(out)
			}
			if out := f.answer(t, card.ID, tc.choice); out.Response != "Finished." {
				t.Fatal(out)
			}
			again := f.answer(t, card.ID, "confirm")
			if again.Card == nil || again.Card.State != tc.state {
				t.Fatal(again)
			}
			want := []string{"list_notes:{}"}
			if tc.choice == "confirm" {
				want = append(want, "change_note:"+args, "change_note:"+middle)
				if !tc.fail {
					want = append(want, `change_note:{"title":"last"}`)
				}
			}
			if !slices.Equal(f.log, want) {
				t.Fatalf("log %q want %q", f.log, want)
			}
			if tc.fail && (again.Card.Calls[1].Error != "notebook offline" || again.Card.Calls[2].State != "Not run") {
				t.Fatal(again.Card)
			}
			if len(f.provider.requests) != 2 {
				t.Fatal("wrong number of model turns")
			}
			msgs := f.provider.requests[1].Messages
			for i, m := range msgs[len(msgs)-4:] {
				if m.ToolCallID != fmt.Sprint("call-", i+1) {
					t.Fatal(msgs)
				}
			}
			history, err := f.h.sessionStore.GetMessages(t.Context(), f.sid)
			if err != nil || len(history) != 3 || history[1].WriteCard == nil || history[1].WriteCard.State != tc.state {
				t.Fatalf("history %v: %+v", err, history)
			}
		})
	}
}

func TestNewMessageLeavesPendingWriteNotRun(t *testing.T) {
	f := newCardFixture(t, "codex", notebookCall(1, "change_note", "{}"))
	card := f.ask(t).Card
	if card == nil {
		t.Fatal("no card")
	}
	f.ask(t)
	if out := f.answer(t, card.ID, "confirm"); out.Card.State != "Not run" || len(f.log) != 0 {
		t.Fatalf("late confirm: %+v calls=%v", out, f.log)
	}
}
