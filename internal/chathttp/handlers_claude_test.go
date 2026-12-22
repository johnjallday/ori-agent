package chathttp

import (
	"context"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/session"
)

// refusingProvider declines every request after its first few replies.
type refusingProvider struct {
	*scriptedChatProvider
	allowed int
}

func (p *refusingProvider) Chat(ctx context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
	if p.allowed == 0 {
		typed := llm.NewProviderError("anthropic", llm.CategoryPolicyRejection, errors.New("INTERNAL-CAUSE"))
		typed.Message = "The safety checks stopped this reply."
		typed.Usage = llm.Usage{PromptTokens: 700, CompletionTokens: 7, TotalTokens: 707}
		return nil, typed
	}
	p.allowed--
	return p.scriptedChatProvider.Chat(ctx, req)
}

func claudeToolThenAnswer() *scriptedChatProvider {
	return &scriptedChatProvider{name: "claude", supportsTools: true, responses: []llm.ChatResponse{
		{FinishReason: "tool_use", ToolCalls: []llm.ToolCall{{ID: "toolu_1", Name: "record_fact", Arguments: `{"fact":"D minor"}`}}},
		{Content: "Noted."},
	}}
}

// A system prompt that changed after the first tool call would discard the
// prompt cache and Claude's thinking in every chat that uses a tool.
func TestChatHandler_ClaudeToolLoopKeepsOneSystemPrompt(t *testing.T) {
	provider := claudeToolThenAnswer()
	h, recorded := newCLIChatTestHandler(t, "claude", "claude-opus-5-6", provider)
	payload := postCLIChat(t, h, "Remember for this workspace: the song is in D minor", "")

	if len(*recorded) != 1 || len(provider.requests) != 2 {
		t.Fatalf("tool ran %d times over %d requests; payload %v", len(*recorded), len(provider.requests), payload)
	}
	first, second := provider.requests[0].SystemPrompt, provider.requests[1].SystemPrompt
	if first != second {
		t.Fatalf("the system prompt changed inside the loop:\n%s\n---\n%s", first, second)
	}
	if !strings.Contains(first, getFollowUpSystemPrompt()) {
		t.Fatalf("the follow-up guidance is missing: %s", first)
	}
}

func TestChatHandler_ClaudeRefusalSaysSo(t *testing.T) {
	for name, allowed := range map[string]int{"first request": 0, "after a tool call": 1} {
		t.Run(name, func(t *testing.T) {
			provider := &refusingProvider{scriptedChatProvider: claudeToolThenAnswer(), allowed: allowed}
			h, recorded := newCLIChatTestHandler(t, "claude", "claude-opus-5-6", provider)
			tracker := llm.NewCostTracker(t.TempDir())
			defer tracker.Close()
			h.SetCostTracker(tracker)
			payload := postCLIChat(t, h, "Remember for this workspace: the song is in D minor", "")
			reply, _ := payload["response"].(string)
			if !strings.Contains(reply, "The safety checks stopped this reply.") || strings.Contains(reply, "INTERNAL-CAUSE") {
				t.Fatalf("reply = %q", reply)
			}
			if len(*recorded) != allowed {
				t.Fatalf("tool ran %d times, want %d", len(*recorded), allowed)
			}
			if got := tracker.GetStats(time.Now().Add(-time.Hour), time.Now().Add(time.Hour)).TotalTokens; got != 707 {
				t.Fatalf("tracked %d tokens, want the refusal's 707", got)
			}
		})
	}
}

// The button belongs to a reply the agent wrote, not to the host's sentence
// about a refusal.
func TestProviderToolLoop_ARefusalDropsThePendingOffer(t *testing.T) {
	for name, allowed := range map[string]int{"refused": 0, "answered": 1} {
		t.Run(name, func(t *testing.T) {
			script := &scriptedChatProvider{name: "claude", supportsTools: true, responses: []llm.ChatResponse{{Content: "Noted."}}}
			provider := &refusingProvider{scriptedChatProvider: script, allowed: allowed}
			h, _ := newCLIChatTestHandler(t, "claude", "claude-opus-5-6", provider)
			ag, err := h.resolveEffectiveAgent("cli-agent", normalizedChatRouteContext{})
			if err != nil {
				t.Fatal(err)
			}
			turn := &chatTurnRecord{}
			turn.acceptOffer(session.ReplyOffer{})
			ctx := context.WithValue(t.Context(), chatTurnKey{}, turn)
			first := claudeToolThenAnswer().responses[0]
			h.runProviderToolLoop(httptest.NewRecorder(), ctx, ctx, providerToolLoopRun{
				Agent: ag, AgentName: "cli-agent", InitialResponse: &first, Provider: provider, ProviderLabel: "claude",
			})
			if _, pending := turn.pendingOffer(); pending != (allowed == 1) {
				t.Fatalf("offer still pending = %v", pending)
			}
		})
	}
}
