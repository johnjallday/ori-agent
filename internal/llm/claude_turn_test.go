package llm

import (
	"encoding/json"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/anthropics/anthropic-sdk-go"
	"github.com/anthropics/anthropic-sdk-go/option"
)

const (
	claudeThinkingToolReply = `{"id":"msg_1","type":"message","role":"assistant","model":"claude-opus-5-6",
		"content":[{"type":"thinking","thinking":"","signature":"SIG-1"},{"type":"redacted_thinking","data":"HIDDEN-1"},
			{"type":"text","text":"Looking."},{"type":"tool_use","id":"toolu_1","name":"look","input":{"b":1,"a":2}}],
		"stop_reason":"tool_use","usage":{"input_tokens":10,"cache_creation_input_tokens":100,"cache_read_input_tokens":1000,"output_tokens":5}}`
	claudeSecondToolReply = `{"id":"msg_2","type":"message","role":"assistant","model":"claude-opus-5-6",
		"content":[{"type":"thinking","thinking":"","signature":"SIG-2"},{"type":"tool_use","id":"toolu_2","name":"look","input":{}}],
		"stop_reason":"tool_use","usage":{"input_tokens":1,"output_tokens":1}}`
	claudePlainReply = `{"id":"msg_3","type":"message","role":"assistant","model":"claude-opus-5-6",
		"content":[{"type":"text","text":"Done."}],"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":1}}`
)

// scriptedClaude serves the replies in order and records each request body.
func scriptedClaude(t *testing.T, replies ...string) (*ClaudeProvider, *[]string) {
	t.Helper()
	var bodies []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		bodies = append(bodies, string(body))
		if len(bodies) > len(replies) {
			http.Error(w, "no reply left", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, replies[len(bodies)-1])
	}))
	t.Cleanup(server.Close)
	return &ClaudeProvider{apiKey: "test-key", directAnthropic: true, httpClient: server.Client(), client: anthropic.NewClient(
		option.WithBaseURL(server.URL), option.WithHTTPClient(server.Client()), option.WithAPIKey("test-key"), option.WithMaxRetries(0))}, &bodies
}

func lookRequest() ChatRequest {
	return ChatRequest{
		Model:        "claude-opus-5-6",
		SystemPrompt: "RULES",
		Messages:     []Message{NewUserMessage("What is in the folder?")},
		Tools: []Tool{{Name: "look", Description: "Look in the folder.", Parameters: map[string]any{
			"type": "object", "properties": map[string]any{"a": map[string]any{"type": "number"}},
			"additionalProperties": false, "$defs": map[string]any{}, "title": "Look", "description": "x", "examples": []any{},
		}}},
	}
}

func mustChat(t *testing.T, provider *ClaudeProvider, req ChatRequest) *ChatResponse {
	t.Helper()
	response, err := provider.Chat(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	return response
}

func TestClaudeProvider_SendsThinkingBackThroughAToolLoop(t *testing.T) {
	provider, bodies := scriptedClaude(t, claudeThinkingToolReply, claudeSecondToolReply, claudePlainReply)
	req := lookRequest()
	first := mustChat(t, provider, req)
	req.Messages = append(req.Messages, AssistantTurn(first), NewToolMessage("toolu_1", "two songs"))
	second := mustChat(t, provider, req)
	req.Messages = append(req.Messages, AssistantTurn(second), NewToolMessage("toolu_2", "three songs"))
	mustChat(t, provider, req)

	var sent struct {
		Messages []struct {
			Role    string           `json:"role"`
			Content []map[string]any `json:"content"`
		} `json:"messages"`
	}
	if err := json.Unmarshal([]byte((*bodies)[2]), &sent); err != nil {
		t.Fatal(err)
	}
	if len(sent.Messages) != 5 {
		t.Fatalf("messages = %d, want 5: %s", len(sent.Messages), (*bodies)[2])
	}
	var kinds []string
	for _, block := range sent.Messages[1].Content {
		kinds = append(kinds, block["type"].(string))
	}
	if got := strings.Join(kinds, ","); got != "thinking,redacted_thinking,text,tool_use" {
		t.Fatalf("first turn went back as %q", got)
	}
	if sent.Messages[1].Content[0]["signature"] != "SIG-1" || sent.Messages[1].Content[1]["data"] != "HIDDEN-1" {
		t.Fatalf("thinking changed on the way back: %v", sent.Messages[1].Content)
	}
	if sent.Messages[3].Content[0]["signature"] != "SIG-2" {
		t.Fatalf("second turn lost its thinking: %v", sent.Messages[3].Content)
	}
}

// Thinking behind anything but its own prefix is a 400 on current models, while
// a turn without any is always accepted.
func TestClaudeProvider_LeavesThinkingOutWhenWhatPrecedesItChanged(t *testing.T) {
	for name, change := range map[string]func(*ClaudeProvider, *ChatRequest){
		"system prompt":   func(_ *ClaudeProvider, r *ChatRequest) { r.SystemPrompt = "OTHER RULES" },
		"tools":           func(_ *ClaudeProvider, r *ChatRequest) { r.Tools = nil },
		"earlier message": func(_ *ClaudeProvider, r *ChatRequest) { r.Messages[0].Content = "Edited" },
		"model":           func(_ *ClaudeProvider, r *ChatRequest) { r.Model = "claude-sonnet-5-6" },
		"API key":         func(p *ClaudeProvider, _ *ChatRequest) { p.textConfiguration = "another key" },
		"the turn's text": func(_ *ClaudeProvider, r *ChatRequest) { r.Messages[1].Content = "Edited" },
	} {
		t.Run(name, func(t *testing.T) {
			provider, bodies := scriptedClaude(t, claudeThinkingToolReply, claudePlainReply)
			req := lookRequest()
			first := mustChat(t, provider, req)
			req.Messages = append(req.Messages, AssistantTurn(first), NewToolMessage("toolu_1", "two songs"))
			change(provider, &req)
			mustChat(t, provider, req)
			if strings.Contains((*bodies)[1], "SIG-1") || strings.Contains((*bodies)[1], "HIDDEN-1") {
				t.Fatalf("stale thinking was sent: %s", (*bodies)[1])
			}
			if !strings.Contains((*bodies)[1], `"id":"toolu_1"`) {
				t.Fatalf("the tool call was lost: %s", (*bodies)[1])
			}
		})
	}
}

func TestClaudeProvider_CachesOnlyToolRequestsToAnthropic(t *testing.T) {
	provider, bodies := scriptedClaude(t, claudePlainReply, claudePlainReply, claudePlainReply)
	mustChat(t, provider, lookRequest())
	plain := lookRequest()
	plain.Tools = nil
	mustChat(t, provider, plain)
	provider.directAnthropic = false
	mustChat(t, provider, lookRequest())
	for i, want := range []bool{true, false, false} {
		if got := strings.Contains((*bodies)[i], `"cache_control"`); got != want {
			t.Errorf("request %d caches = %v, want %v", i+1, got, want)
		}
	}
}

func TestClaudeProvider_WritesToolSchemasInOneOrder(t *testing.T) {
	provider := NewClaudeProvider(ProviderConfig{APIKey: "test-key"})
	var first string
	for range 50 {
		encoded, err := json.Marshal(provider.convertTools(lookRequest().Tools))
		if err != nil {
			t.Fatal(err)
		}
		if first == "" {
			first = string(encoded)
			for _, want := range []string{`"type":"object"`, `"properties":{"a"`, `"additionalProperties":false`, `"title":"Look"`} {
				if !strings.Contains(first, want) {
					t.Fatalf("schema lost %s: %s", want, first)
				}
			}
		} else if string(encoded) != first {
			t.Fatalf("schema changed order:\n%s\n%s", first, encoded)
		}
	}
}

func TestClaudeProvider_RefusalIsATypedErrorWithoutItsContent(t *testing.T) {
	provider, _ := scriptedClaude(t, `{"id":"msg_1","type":"message","role":"assistant","model":"claude-opus-5-6",
		"content":[{"type":"text","text":"PARTIAL"},{"type":"tool_use","id":"toolu_1","name":"look","input":{}}],
		"stop_reason":"refusal","stop_details":{"type":"refusal","category":"cyber","explanation":"EXPLANATION"},
		"usage":{"input_tokens":1,"output_tokens":1}}`)
	response, err := provider.Chat(t.Context(), lookRequest())
	if response != nil {
		t.Fatalf("a refused response reached the caller: %+v", response)
	}
	typed, ok := AsProviderError(err)
	if !ok || typed.Category != CategoryPolicyRejection || typed.Retryable {
		t.Fatalf("err = %#v", err)
	}
	if FailedUsage(err).TotalTokens != 2 {
		t.Fatalf("a billed refusal lost its usage: %+v", FailedUsage(err))
	}
	if !strings.Contains(err.Error(), "cyber") || strings.Contains(err.Error(), "PARTIAL") || strings.Contains(err.Error(), "EXPLANATION") {
		t.Fatalf("error text: %v", err)
	}
}

func TestClaudeProvider_CountsAndPricesCachedTokens(t *testing.T) {
	provider, _ := scriptedClaude(t, claudeThinkingToolReply)
	usage := mustChat(t, provider, lookRequest()).Usage
	if usage != (Usage{PromptTokens: 1110, CacheReadTokens: 1000, CacheWriteTokens: 100, CompletionTokens: 5, TotalTokens: 1115}) {
		t.Fatalf("usage = %+v", usage)
	}
	tracker := NewCostTracker(t.TempDir())
	defer tracker.Close()
	// 10 plain + 1000 at a tenth + 100 at one and a quarter = 235 input tokens at $4, 5 output at $20.
	want := (235*4.0 + 5*20.0) / 1_000_000
	if cost, _ := tracker.calculateCost("claude", "claude-opus-5-6", usage); math.Abs(cost-want) > 1e-12 {
		t.Fatalf("cost = %v, want %v", cost, want)
	}
}
