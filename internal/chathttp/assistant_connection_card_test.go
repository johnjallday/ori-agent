package chathttp

import (
	"context"
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/toolapi"
)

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
