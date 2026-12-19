package server

import (
	"github.com/johnjallday/ori-agent/internal/awayreview"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/modelinfo"
)

// A dedicated, explicitly named API route. Never discover a default model,
// inherit a manager's tools, or fall back to another account or processor.
func (b *ServerBuilder) awayAnalyzer() awayreview.Processor {
	if b.llmFactory == nil {
		return awayreview.Processor{}
	}
	raw, err := b.llmFactory.GetProvider("claude")
	api, ok := raw.(*llm.ClaudeProvider)
	if err != nil || !ok || api == nil || !api.Capabilities().SupportsIsolatedChat {
		return awayreview.Processor{}
	}
	provider, pin := api.DirectTextDestination()
	const model = "claude-haiku-4-5-20251001"
	maximum := awayHaikuLimit(modelinfo.ExactClaudePricing(model))
	if maximum == 0 || pin == "" {
		return awayreview.Processor{}
	}
	return awayreview.Processor{Provider: provider, Model: model, Pin: pin, MaxCents: maximum, Chat: api.Chat}
}

// Standard Messages, no tools, caching, long-context beta or other billable
// extras. Reserve the model's entire context as input (including framing),
// plus the output cap, not an estimate from text size or a post-call meter.
// An unreviewed tariff change must disable this offer, not change its cost.
func awayHaikuLimit(price *modelinfo.ModelPricing) int {
	if price == nil || price.IsLegacy() || price.InputPer1M != 1 || price.OutputPer1M != 5 {
		return 0
	}
	const microDollars = 200_000 + 5*awayreview.OutputTokens
	return (microDollars + 9_999) / 10_000
}
