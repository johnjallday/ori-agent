package agenthttp

import (
	"context"
	"reflect"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
)

type inventoryFunc func(context.Context, string, string) HQInventory

func (f inventoryFunc) HQInventory(ctx context.Context, hq, agent string) HQInventory {
	return f(ctx, hq, agent)
}

func TestAssistantServerCallsStayBrokeredAcrossProviders(t *testing.T) {
	for _, name := range []string{"claude", "claude_code", "codex"} {
		t.Run(name, func(t *testing.T) {
			f := newReaderFixture(t)
			f.handler.SetConversationStore(newFakeConversationStore())
			f.handler.LLMFactory.Register(name, f.provider)
			f.handler.SystemModel = stubSystemModel{provider: name, model: "demo"}
			reads := 0
			f.handler.HQConnections = inventoryFunc(func(_ context.Context, hq, agent string) HQInventory {
				if hq != f.work.HQWorkspaceID || agent != f.work.ConversationAgent {
					t.Fatal("looked up page connections")
				}
				return HQInventory{Servers: []string{"Notebook"}, Tools: []HQTool{{Definition: llm.Tool{Name: "hq_server_demo"}, Prepare: func(context.Context, string) (HQCall, error) {
					return HQCall{Read: func(context.Context) (string, error) { reads++; return strings.Repeat("x", 8100), nil }}, nil
				}}}}
			})
			f.provider.script = []llm.ChatResponse{toolCall("hq_server_demo", nil), {Content: "Summary."}}
			reply := f.handler.Ask(t.Context(), HomeAssistantAskRequest{Context: f.refs, Conversation: &HomeAssistantConversationRef{}, Prompt: "Look in Notebook", Intent: "assistant_conversation"})
			if reads != 1 || reply.Response != "Summary." || len(f.provider.requests) != 2 {
				t.Fatalf("reads=%d reply=%+v", reads, reply)
			}
			for _, req := range f.provider.requests {
				if len(req.MCPServers) != 0 || req.WorkspaceDir != "" || req.ExecutionScope != nil || !strings.Contains(req.SystemPrompt, "Notebook") {
					t.Fatal("native config or missing broker")
				}
			}
			msgs := f.provider.requests[1].Messages
			text := msgs[len(msgs)-1].Content
			if !strings.Contains(text, "External server reference data") || !strings.Contains(text, `"partial":true`) || strings.Contains(text, strings.Repeat("x", 8001)) {
				t.Fatal("unbounded or unlabeled tool result")
			}
		})
	}
}

func TestAssistantServerFreeTurnsPreserveModelInputs(t *testing.T) {
	f := newReaderFixture(t)
	f.handler.SetConversationStore(newFakeConversationStore())
	called := 0
	req := HomeAssistantAskRequest{Prompt: "Look in notebook", Intent: "assistant_conversation", Conversation: &HomeAssistantConversationRef{}, Context: f.refs}
	f.handler.Ask(t.Context(), req)
	before := f.provider.requests[0]
	f.handler.HQConnections = inventoryFunc(func(context.Context, string, string) HQInventory { called++; return HQInventory{} })
	f.handler.Ask(t.Context(), req)
	after := f.provider.requests[1]
	if called != 1 || !reflect.DeepEqual(before.Tools, after.Tools) || before.SystemPrompt != after.SystemPrompt {
		t.Fatal("empty inventory changed model input")
	}
	req.Prompt = "Hello!"
	f.handler.Ask(t.Context(), req)
	req.Prompt = "What tickets are open?"
	req.Intent = "app_introspection"
	f.handler.Ask(t.Context(), req)
	req.Intent = "assistant_conversation"
	req.Conversation = nil
	f.handler.Ask(t.Context(), req)
	if called != 1 {
		t.Fatal("discovery escaped the attended conversation or blocked a greeting")
	}
}
