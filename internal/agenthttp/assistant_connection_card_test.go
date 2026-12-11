package agenthttp

import (
	"context"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/assistantcontext"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/session"
)

func (s *fakeConversationStore) AppendHQTurn(ctx context.Context, id string, _ assistantcontext.SaveOwner, user, answer string, _ *assistantcontext.Attribution, reads []session.ServerRead) ([]PersonalAssistantConversationMessage, error) {
	var out []PersonalAssistantConversationMessage
	if user != "" {
		m, err := s.Append(ctx, id, "user", user)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	a, err := s.Append(ctx, id, "assistant", answer)
	a.ServerReads = reads
	return append(out, a), err
}

type cardBrokerProbe struct {
	inventoryFunc
	check     func(context.Context) error
	resume    func(context.Context, []HQResult) HomeAssistantAskResponse
	dismissed []string
}

func (b *cardBrokerProbe) DismissHQCard(_ context.Context, id string) bool {
	b.dismissed = append(b.dismissed, id)
	return true
}
func (b *cardBrokerProbe) SaveHQCard(ctx context.Context, hq, hire, sid string, w []HQWrite, _ []session.ServerRead, check func(context.Context) error, resume func(context.Context, []HQResult) HomeAssistantAskResponse) (*session.WriteCard, error) {
	b.check, b.resume = check, resume
	return &session.WriteCard{ID: "card", SessionID: sid, WorkspaceID: hq, Agent: hire, Calls: []session.WriteCardCall{w[0].Receipt()}}, check(ctx)
}

type probeWrite struct{}

func (probeWrite) Receipt() session.WriteCardCall {
	return session.WriteCardCall{Tool: "add", Arguments: `{"title":"Fern"}`}
}

func TestAssistantWriteContinuesMixedStepWithoutReplayingAnyCall(t *testing.T) {
	f := newConversationFixture(t)
	p := &scriptedPanelProvider{}
	f.handler.LLMFactory.Register("scripted", p)
	calls := 0
	b := &cardBrokerProbe{inventoryFunc: func(context.Context, string, string) HQInventory {
		return HQInventory{Servers: []string{"Demo"}, Tools: []HQTool{{Definition: llm.Tool{Name: "hq_server_read"}, Prepare: func(context.Context, string) (HQCall, error) {
			return HQCall{Read: func(context.Context) (string, error) { calls++; return "private server result", nil }}, nil
		}}, {Definition: llm.Tool{Name: "hq_server_write"}, Prepare: func(context.Context, string) (HQCall, error) { return HQCall{Write: probeWrite{}}, nil }}}}
	}}
	f.handler.HQConnections = b
	p.script = []llm.ChatResponse{{ToolCalls: []llm.ToolCall{{Name: "hq_server_write", ID: "w", Arguments: "{}"}, {Name: "hq_server_read", ID: "r", Arguments: "{}"}}}, {Content: "Finished."}}
	first := f.say("Add Fern", " ")
	if first.WriteCard == nil || calls != 1 || len(p.requests) != 1 {
		t.Fatalf("missing pause: %+v", first)
	}
	sid := first.Conversation.ID
	msgs, _ := f.store.Messages(t.Context(), sid)
	if len(msgs) != 1 || msgs[0].Role != "user" {
		t.Fatalf("missing user before card: %+v", msgs)
	}
	f.context.AssistantID += "replaced"
	if b.check(t.Context()) == nil {
		t.Fatal("replacement hire accepted")
	}
	f.context.AssistantID = strings.TrimSuffix(f.context.AssistantID, "replaced")
	out := b.resume(t.Context(), []HQResult{{State: "Declined", Text: "declined"}})
	if out.Response != "Finished." || calls != 1 || len(b.dismissed) != 0 {
		t.Fatalf("bad resume: %+v", out)
	}
	chat := p.requests[1].Messages
	if !strings.Contains(chat[len(chat)-2].Content, "declined") || !strings.Contains(chat[len(chat)-1].Content, "private server result") {
		t.Fatal("results out of order")
	}
	msgs, _ = f.store.Messages(t.Context(), sid)
	if len(msgs) != 2 || msgs[1].Content != "Finished." {
		t.Fatal("duplicated user or stored tool data")
	}
	f.say("hello", sid)
	if len(b.dismissed) != 1 || b.dismissed[0] != sid {
		t.Fatal("new message did not withdraw its card")
	}
}
