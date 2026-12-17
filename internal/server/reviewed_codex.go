package server

import (
	"context"
	"errors"
	"strings"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/types"
)

// The CLI controls its transport and generation budget. Only callers with a
// separate Codex disclosure may use this, never as a BoundedTextProvider.
type codexTextReview struct {
	pin  string
	send func(ctx context.Context, system, payload string, maxBytes int) (string, error)
}

func reviewCodexText(p *llm.CodexProvider, settings types.Settings) (codexTextReview, string) {
	var none codexTextReview
	if settings.MaxOutputTokens > 0 {
		return none, "Codex can’t enforce this agent’s output token limit. Choose a direct API or local model."
	}
	if p == nil {
		return none, "Check your Codex CLI installation and subscription sign-in, then restart Ori."
	}
	binding, err := p.IsolatedReviewBinding()
	switch {
	case errors.Is(err, llm.ErrCodexUserInstructions):
		return none, "Codex would add global AGENTS.md instructions. Choose another model for isolated chat."
	case errors.Is(err, llm.ErrCodexReviewLogin):
		return none, "Sign in to Codex with your subscription, not an API key, then try again."
	case err != nil || binding == "":
		return none, "This installation can’t run without tools. Update Codex or choose another model."
	}
	return codexTextReview{
		pin: binding + ":" + settings.ReasoningEffort,
		send: func(ctx context.Context, system, payload string, maxBytes int) (string, error) {
			return p.SendIsolatedReview(ctx, binding, llm.ChatRequest{
				Model: strings.TrimSpace(settings.Model), ReasoningEffort: settings.ReasoningEffort, Isolated: true, SingleAttempt: true,
				SystemPrompt: system, Messages: []llm.Message{llm.NewUserMessage(payload)},
			}, maxBytes)
		},
	}, ""
}
