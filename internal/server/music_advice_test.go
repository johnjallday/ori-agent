package server

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/types"
)

func TestMusicAdviceIsolatedSingleTurn(t *testing.T) {
	p := &suggestionTextProvider{response: llm.ChatResponse{Content: "reply"}}
	settings := types.Settings{Model: "test", MaxOutputTokens: 1200}
	m, ok := isolatedMusicModel("local", p, settings)
	if !ok || len(p.requests) != 0 {
		t.Fatal("model probe")
	}
	text, err := m.Ask(t.Context(), "instructions", "evidence", 100)
	if err != nil || text != "reply" || len(p.requests) != 1 {
		t.Fatal(err)
	}
	r := p.requests[0]
	if !r.Isolated || !r.SingleAttempt || r.Model != "test" || r.MaxTokens != 1200 || r.ProviderConfiguration != "test-endpoint" || r.SystemPrompt != "instructions" || len(r.Messages) != 1 || r.Messages[0].Content != "evidence" || llm.CheckIsolatedRequest(r) != nil {
		t.Fatalf("%+v", r)
	}
	if _, err := m.Ask(t.Context(), "instructions", "evidence", 2); err == nil {
		t.Fatal("oversize reply")
	}
	if _, ok := isolatedMusicModel("unsupported", &isolatedCLIProvider{}, settings); ok {
		t.Fatal("unbounded provider")
	}
}
