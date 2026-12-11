package chathttp

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/toolapi"
)

// Both drawer recipients still use their original authority paths: the
// workspace agent's write is gated by /api/chat, and HQ cannot do setup.
func TestDrawerWorkspaceAgentWriteStillWaitsOnWorkspaceCard(t *testing.T) {
	f := newCardFixture(t, "claude", notebookCall(1, "change_note", `{"title":"Demo"}`))
	d, _ := f.post(t, "/api/chat", f.sid, map[string]any{"question": "Please use the notebook tools now.", "agent_name": "cli-agent", "route_context": map[string]string{"origin": "personal_assistant_panel", "surface": "workspace", "workspace_id": f.ws, "session_id": f.sid}})
	if d.Card == nil || d.Card.WorkspaceID != f.ws || d.Card.Agent != "cli-agent" || len(f.log) != 0 {
		t.Fatalf("wrong waiting workspace card: %+v", d)
	}
	f.answer(t, d.Card.ID, "decline")
	if len(f.log) != 0 {
		t.Fatal("declined workspace call ran")
	}
}

func TestHQChatStillRefusesBothSetupOperations(t *testing.T) {
	f, _, _ := setupCardFixture(t, "codex")
	f.h.SetHQVisibilityDeps(HQVisibilityDeps{IsDesignatedHQ: func(context.Context, string) (bool, error) { return true, nil }})
	for _, cmd := range []string{`{"action":"attach","server_name":"notebook"}`, `{"action":"install","link":"https://example.com/owner/Notebook"}`} {
		q := "/tool workspace_manage_mcp " + cmd
		d, _ := f.post(t, "/api/chat", f.sid, map[string]any{"question": q, "typed_text": q, "agent_name": "cli-agent", "route_context": map[string]string{"surface": "workspace_chat", "workspace_id": f.ws}})
		if d.Card != nil || !strings.Contains(d.Response, "setup is not available in HQ") {
			t.Fatalf("unexpected HQ setup reply: %+v", d)
		}
	}
}

func TestHQCardValidatesWholeBatchBeforeFirstEffect(t *testing.T) {
	for _, revoked := range []bool{false, true} {
		f := newCardFixture(t, "claude_code")
		effects, resumes := 0, 0
		t1 := &nativeUtilityTool{definition: toolapi.ToolDefinition{Name: "add"}, call: func(context.Context, string) (string, error) { effects++; return "ok", nil }}
		writes := []agenthttp.HQWrite{}
		for i := range 2 {
			writes = append(writes, &writeProposal{original: t1, call: session.WriteCardCall{Tool: "add", Arguments: "{}", State: "Waiting"}, resolveHQ: func(context.Context) (*connectedChatTool, error) {
				if i == 1 && revoked {
					return nil, errors.New("grant removed")
				}
				return &connectedChatTool{Tool: t1}, nil
			}})
		}
		card, err := f.h.SaveHQCard(t.Context(), f.ws, "cli-agent", f.sid, writes, nil, func(context.Context) error { return nil }, func(context.Context, []agenthttp.HQResult) agenthttp.HomeAssistantAskResponse {
			resumes++
			return agenthttp.HomeAssistantAskResponse{Response: "done"}
		})
		if err != nil || effects != 0 {
			t.Fatal(err, effects)
		}
		f.answer(t, card.ID, "confirm")
		again := f.answer(t, card.ID, "confirm")
		if again.Card == nil {
			t.Fatal("missing immutable receipt")
		}
		if revoked {
			if effects != 0 || resumes != 0 || again.Card.State != "Expired" {
				t.Fatal("partial dispatch on revocation")
			}
		} else if effects != 2 || resumes != 1 || again.Card.State != "Ran" {
			t.Fatal("did not run exactly once")
		}
	}
}
