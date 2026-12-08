package server

import (
	"errors"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/vault"
)

// An agent created without a model is saved with none (no gpt-5-nano), and its
// look runs on Ori's default model once there is one; before that the look
// says plainly that no model is set.
func TestToolModel_AnAgentCreatedWithoutAModelLooksOnOrisDefault(t *testing.T) {
	dir := t.TempDir()
	st, err := store.NewFileStore(filepath.Join(dir, "agents.json"), loadDefaultSettings())
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateAgent("Album Manager", &store.CreateAgentConfig{}); err != nil {
		t.Fatal(err)
	}
	saved, _ := st.GetAgent("Album Manager")
	if saved.Settings.Model != "" || saved.Settings.Provider != "" {
		t.Fatalf("created with %q/%q, want no model", saved.Settings.Provider, saved.Settings.Model)
	}

	cfg := config.NewManagerWithSecretStore(filepath.Join(dir, "settings.json"), vault.NewMemorySecretStore())
	factory := llm.NewFactory()
	factory.Register("claude", hireProvider{modelListProvider{"claude", []string{"claude-sonnet-5-5"}}, llm.ProviderTypeCloud, true})
	b := &ServerBuilder{st: st, configManager: cfg, llmFactory: factory}

	_, _, err = b.rootAgentToolModel("Album Manager")
	var noModel *folderlook.ModelError
	if !errors.As(err, &noModel) || noModel.Cause.Kind != folderlook.CauseNoModel {
		t.Fatalf("with no default: err = %v, want no model", err)
	}

	if err := cfg.SetSystemModel("claude", "claude-sonnet-5-5"); err != nil {
		t.Fatal(err)
	}
	chat, ref, err := b.rootAgentToolModel("Album Manager")
	if err != nil || chat == nil || ref.Model != "claude-sonnet-5-5" || ref.Provider != "Anthropic" {
		t.Fatalf("with a default: %v %+v", err, ref)
	}
	if again, _ := st.GetAgent("Album Manager"); again.Settings.Model != "" {
		t.Fatalf("the look saved the default into the agent: %q", again.Settings.Model)
	}
}
