package types

import "strings"

// LegacyPlaceholderModel is the model Ori's agent store used to fill into an
// agent created without one, with no provider beside it. Nobody chose it: the
// hire said "No model yet" or "Use app default". Saved with no provider it
// means the same as no model at all.
const LegacyPlaceholderModel = "gpt-5-nano"

// UsesDefaultModel reports whether the agent has no model of its own and so
// runs on Ori's default model ("Use app default"): its model is empty, or it is
// the store's old placeholder with no provider.
func (s Settings) UsesDefaultModel() bool {
	model := strings.TrimSpace(s.Model)
	if model == "" {
		return true
	}
	return strings.TrimSpace(s.Provider) == "" && strings.EqualFold(model, LegacyPlaceholderModel)
}

// WithDefaultModel returns the settings an agent runs on. An agent with a model
// of its own keeps it; one without takes Ori's default provider and model.
// With no default given (none is set), the settings come back unchanged, so an
// agent without a model still reports that it has none.
func (s Settings) WithDefaultModel(provider, model string) Settings {
	provider, model = strings.TrimSpace(provider), strings.TrimSpace(model)
	if provider == "" || model == "" || !s.UsesDefaultModel() {
		return s
	}
	s.Provider, s.Model = provider, model
	// Keep only a reasoning level the default model accepts.
	s.ReasoningEffort = NormalizeReasoningEffortFor(provider, model, s.ReasoningEffort)
	return s
}
