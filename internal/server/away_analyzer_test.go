package server

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/modelinfo"
)

func TestAwayAnalyzerRequiresDirectBoundedPricedModel(t *testing.T) {
	b := &ServerBuilder{llmFactory: llm.NewFactory()}
	if p := b.awayAnalyzer(); p.Chat != nil {
		t.Fatal("missing provider")
	}
	for _, price := range []*modelinfo.ModelPricing{nil, {}, {InputPer1M: 2, OutputPer1M: 5}, modelinfo.ExactClaudePricing("claude-haiku-4-5-20251001-extra")} {
		if awayHaikuLimit(price) != 0 {
			t.Fatal("accepted unknown tariff")
		}
	}
	for _, endpoint := range []string{"https://example.invalid", ""} {
		t.Setenv("ANTHROPIC_BASE_URL", endpoint)
		api := llm.NewClaudeProvider(llm.ProviderConfig{APIKey: "test-only"})
		b.llmFactory.Register("claude", api)
		p := b.awayAnalyzer()
		if endpoint != "" && p.Chat != nil {
			t.Fatal("accepted override")
		}
		if endpoint == "" && (p.Model != "claude-haiku-4-5-20251001" || p.MaxCents != 21 || p.Pin == "" || p.Chat == nil) {
			t.Fatal("missing direct route")
		}
		if endpoint == "" {
			api.UpdateClient("different-test-account")
			if p.Pin == b.awayAnalyzer().Pin {
				t.Fatal("credential change kept consent")
			}
		}
	}
}
