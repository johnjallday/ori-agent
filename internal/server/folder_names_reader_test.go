package server

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/types"
)

// listedTextProvider fails the test when its models are listed: naming the
// model for the question must reach no provider.
type listedTextProvider struct {
	suggestionTextProvider
	t *testing.T
}

func (p *listedTextProvider) DefaultModels() []string {
	p.t.Error("the models were listed")
	return nil
}

func (p *listedTextProvider) HasModel(string) bool {
	p.t.Error("the provider was asked for a model")
	return true
}

// refusingCLI is a CLI that can isolate a call, but not on one of its models.
type refusingCLI struct{ isolatedCLIProvider }

func (*refusingCLI) CheckIsolatedModel(model string) error {
	if model == "gpt-refused" {
		return llm.ErrIsolationUnsupported
	}
	return nil
}

func TestFolderNamesReaderNamesTheAssistantsOwnModel(t *testing.T) {
	f := newDraftServerFixture(t)
	b := f.builder
	assistant, err := b.personalAssistantService.Get(t.Context(), "local")
	if err != nil {
		t.Fatal(err)
	}
	b.llmFactory.Clear()
	cloud, local, cli, plain := &listedTextProvider{t: t}, &listedTextProvider{t: t}, &refusingCLI{}, &capturingChatProvider{}
	b.llmFactory.Register("claude", cloud)
	b.llmFactory.Register("lmstudio", local)
	b.llmFactory.Register("codex", cli)
	b.llmFactory.Register("claude_code", plain)
	runOn := func(settings types.Settings) {
		t.Helper()
		if err := b.st.UpdateAgent(assistant.GlobalAgentProfile, func(profile *agent.Agent) error {
			profile.Settings = settings
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	setDefault := func(provider, model string) {
		t.Helper()
		if err := b.configManager.SetSystemModel(provider, model); err != nil {
			t.Fatal(err)
		}
	}
	pins := map[string]bool{}
	for _, tc := range []struct {
		what                   string
		settings               types.Settings
		defaultOn, defaultName string
		want                   string
	}{
		{what: "nothing set"},
		{what: "the default model", defaultOn: "lmstudio", defaultName: "small", want: "small (lmstudio)"},
		{what: "its own model", settings: types.Settings{Provider: "anthropic", Model: "claude-a"}, defaultOn: "lmstudio", defaultName: "small", want: "claude-a (claude)"},
		{what: "a model that names its provider", settings: types.Settings{Model: "claude-b"}, want: "claude-b (claude)"},
		{what: "a model of no known provider", settings: types.Settings{Model: "small"}, defaultOn: "claude", defaultName: "claude-a"},
		{what: "a provider that is not registered", settings: types.Settings{Provider: "gemini", Model: "g"}, defaultOn: "claude", defaultName: "claude-a"},
		{what: "a provider without an isolated chat", settings: types.Settings{Provider: "claude_code", Model: "sonnet"}},
		{what: "codex", settings: types.Settings{Provider: "codex", Model: "gpt"}, want: "gpt (codex)"},
		{what: "codex on a model it refuses", settings: types.Settings{Provider: "codex", Model: "gpt-refused"}},
		{what: "codex under a token cap", settings: types.Settings{Provider: "codex", Model: "gpt", MaxOutputTokens: 400}},
	} {
		runOn(tc.settings)
		setDefault(tc.defaultOn, tc.defaultName)
		reader, ok := b.folderNamesReader(t.Context(), "local")
		if ok != (tc.want != "") || reader.Model != tc.want {
			t.Errorf("%s: %q %v, want %q", tc.what, reader.Model, ok, tc.want)
		}
		if ok && pins[reader.Pin] {
			t.Errorf("%s: the same pin as another model", tc.what)
		}
		pins[reader.Pin] = true
	}
	if len(cloud.requests)+len(local.requests)+len(cli.requests)+len(plain.requests) != 0 {
		t.Fatal("naming the model sent something")
	}

	// The one call is the names-only one, and nothing of the person's rides along.
	runOn(types.Settings{Provider: "claude", Model: "claude-a", SystemPrompt: "PRIVATE INSTRUCTION", MaxOutputTokens: 900})
	reader, ok := b.folderNamesReader(t.Context(), "local")
	if !ok {
		t.Fatal("no reader")
	}
	if _, err := reader.Ask(t.Context(), "the prompt", "the names"); err != nil || len(cloud.requests) != 1 {
		t.Fatalf("%v, %d requests", err, len(cloud.requests))
	}
	r := cloud.requests[0]
	if !r.Isolated || !r.SingleAttempt || llm.CheckIsolatedRequest(r) != nil || r.Model != "claude-a" || r.SystemPrompt != "the prompt" || len(r.Messages) != 1 || r.Messages[0].Content != "the names" || r.MaxTokens != 900 || r.ProviderConfiguration != "test-endpoint" {
		t.Fatalf("request: %+v", r)
	}
	if other, ok := b.folderNamesReader(t.Context(), "somebody else"); ok {
		t.Errorf("another owner got %q", other.Model)
	}
}
