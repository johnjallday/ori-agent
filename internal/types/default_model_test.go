package types

import "testing"

func TestSettings_AnAgentWithoutAModelRunsOnOrisDefault(t *testing.T) {
	for _, tc := range []struct {
		name         string
		in           Settings
		usesDefault  bool
		wantProvider string
		wantModel    string
	}{
		{"no model", Settings{}, true, "claude", "claude-sonnet-5-5"},
		{"blank model", Settings{Model: "  "}, true, "claude", "claude-sonnet-5-5"},
		{"a provider but no model", Settings{Provider: "openai"}, true, "claude", "claude-sonnet-5-5"},
		{"the store's old placeholder with no provider", Settings{Model: "gpt-5-nano"}, true, "claude", "claude-sonnet-5-5"},
		{"gpt-5-nano chosen on OpenAI", Settings{Model: "gpt-5-nano", Provider: "openai"}, false, "openai", "gpt-5-nano"},
		{"a model of its own", Settings{Model: "gemini-x", Provider: "gemini"}, false, "gemini", "gemini-x"},
		{"a model without a provider", Settings{Model: "claude-opus-5-5"}, false, "", "claude-opus-5-5"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.in.UsesDefaultModel(); got != tc.usesDefault {
				t.Fatalf("UsesDefaultModel = %v", got)
			}
			got := tc.in.WithDefaultModel("claude", "claude-sonnet-5-5")
			if got.Provider != tc.wantProvider || got.Model != tc.wantModel {
				t.Fatalf("WithDefaultModel = %s/%s", got.Provider, got.Model)
			}
		})
	}
}

func TestSettings_WithNoDefaultAnAgentKeepsWhatItHas(t *testing.T) {
	for _, in := range []Settings{{}, {Model: "gpt-5-nano"}, {Provider: "openai"}} {
		if got := in.WithDefaultModel("", ""); got != in {
			t.Fatalf("%+v became %+v with no default", in, got)
		}
		if got := in.WithDefaultModel("claude", ""); got != in {
			t.Fatalf("%+v became %+v with half a default", in, got)
		}
	}
}

func TestSettings_TheDefaultKeepsOnlyAReasoningLevelItAccepts(t *testing.T) {
	codex := Settings{ReasoningEffort: "high"}.WithDefaultModel("codex", "gpt-6.1-sol")
	if codex.ReasoningEffort != "high" {
		t.Fatalf("codex effort = %q", codex.ReasoningEffort)
	}
	api := Settings{ReasoningEffort: "high"}.WithDefaultModel("claude", "claude-sonnet-5-5")
	if api.ReasoningEffort != "" {
		t.Fatalf("an API model takes no level, got %q", api.ReasoningEffort)
	}
}
