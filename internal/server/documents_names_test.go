package server

import (
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/types"
)

func TestDocumentsNamesUsesOnlyTheManagersIsolatedModel(t *testing.T) {
	const payload = `{"folders_by_id_starting_at_1":["Flights","Hotels"]}`
	for _, name := range []string{"codex", "anthropic"} {
		t.Run(name, func(t *testing.T) {
			settings := types.Settings{Provider: name, Model: "gpt-6.3-astra", ReasoningEffort: "low"}
			cli, api := &isolatedCLIProvider{}, &suggestionTextProvider{}
			if name == "anthropic" {
				settings.Model, settings.MaxOutputTokens = "claude-sonnet-4-6", 600
			}
			b, id := suggestionLeadWith(t, settings)
			b.llmFactory.Register("codex", cli)
			b.llmFactory.Register("claude", api)
			if _, err := b.askDocumentsNames(t.Context(), id, "missing", "system", payload); !errors.Is(err, folderlook.ErrNoModel) {
				t.Fatal(err)
			}
			if _, err := b.askDocumentsNames(t.Context(), id, "Avery", "system", payload); err != nil {
				t.Fatal(err)
			}
			requests := append(cli.requests, api.requests...)
			if len(requests) != 1 {
				t.Fatalf("got %d calls", len(requests))
			}
			r := requests[0]
			if !r.SingleAttempt || !r.Isolated || llm.CheckIsolatedRequest(r) != nil || r.Model != settings.Model || r.ReasoningEffort != "low" || r.SystemPrompt != "system" || len(r.Messages) != 1 || r.Messages[0].Content != payload || r.Messages[0].Role != "user" || r.MaxTokens != settings.MaxOutputTokens {
				t.Fatalf("unexpected request: %+v", r)
			}
			if name == "codex" && (len(cli.requests) != 1 || r.ProviderConfiguration != "") || name == "anthropic" && (len(api.requests) != 1 || r.ProviderConfiguration != "test-endpoint") {
				t.Fatal("wrong destination")
			}
		})
	}
}

func TestDocumentsNamesNeverFallsBackToANormalChat(t *testing.T) {
	for _, settings := range []types.Settings{
		{Provider: "claude_code", Model: "sonnet"},
		{Provider: "codex", Model: "gpt-6.3-astra", MaxOutputTokens: 400},
		{Provider: "openai", Model: "unavailable"},
		{},
	} {
		b, id := suggestionLeadWith(t, settings)
		cli := &isolatedCLIProvider{}
		b.llmFactory.Register("codex", cli)
		b.llmFactory.Register("claude_code", cli)
		if _, err := b.askDocumentsNames(t.Context(), id, "Avery", "system", "{}"); err == nil || len(cli.requests) > 0 {
			t.Fatalf("unexpected call: %s", settings.Provider)
		}
	}
}
