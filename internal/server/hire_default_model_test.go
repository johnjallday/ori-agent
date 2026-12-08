package server

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/vault"
)

// hireDefaultBuilder is a builder with settings on disk and Claude and OpenAI
// registered, and no default model.
func hireDefaultBuilder(t *testing.T) (*ServerBuilder, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "settings.json")
	cfg := config.NewManagerWithSecretStore(path, vault.NewMemorySecretStore())
	factory := llm.NewFactory()
	factory.Register("claude", hireProvider{modelListProvider{"claude", []string{"claude-sonnet-5-5"}}, llm.ProviderTypeCloud, true})
	factory.Register("openai", hireProvider{modelListProvider{"openai", []string{"gpt-x"}}, llm.ProviderTypeCloud, true})
	return &ServerBuilder{configManager: cfg, llmFactory: factory}, path
}

func TestHireDefaultModel_TheFirstHiresModelBecomesTheDefaultAndIsNeverReplaced(t *testing.T) {
	b, path := hireDefaultBuilder(t)
	hiring := folderAgentHiring{builder: b}
	if hiring.DefaultModelSet() {
		t.Fatal("a fresh profile has no default model")
	}
	if err := hiring.SaveDefaultModel(context.Background(), "claude", "claude-sonnet-5-5"); err != nil {
		t.Fatal(err)
	}
	if !hiring.DefaultModelSet() {
		t.Fatal("the hire's model should now be the default")
	}
	// Saved to settings.json, as a Settings save would.
	reloaded := config.NewManagerWithSecretStore(path, vault.NewMemorySecretStore())
	if err := reloaded.Load(); err != nil {
		t.Fatal(err)
	}
	if provider, model := reloaded.GetSystemModel(); provider != "claude" || model != "claude-sonnet-5-5" {
		t.Fatalf("saved default = %s/%s", provider, model)
	}
	// A later hire (or one whose card was drawn before) changes nothing.
	if err := hiring.SaveDefaultModel(context.Background(), "openai", "gpt-x"); err != nil {
		t.Fatal(err)
	}
	if err := b.hireDefaultModelForRoles("openai", "gpt-x", ""); err != nil {
		t.Fatal(err)
	}
	if provider, model := b.configManager.GetSystemModel(); provider != "claude" || model != "claude-sonnet-5-5" {
		t.Fatalf("the default was replaced: %s/%s", provider, model)
	}
}

func TestHireDefaultModel_AModelThatCannotBeSavedIsRefusedInTheDialogsWords(t *testing.T) {
	b, _ := hireDefaultBuilder(t)
	// Gemini is a known provider with no key here.
	err := folderAgentHiring{builder: b}.SaveDefaultModel(context.Background(), "gemini", "gemini-x")
	var refusal *folderagent.Refusal
	if !errors.As(err, &refusal) || refusal.Code != "agent_model_unavailable" || refusal.Status != http.StatusBadRequest ||
		!strings.HasPrefix(refusal.Message, "Gemini is not available here, so nothing was hired.") {
		t.Fatalf("err = %v (%+v)", err, refusal)
	}
	if b.defaultModelSet() {
		t.Fatal("a refused model must not become the default")
	}
	// The roles dialog gets the same words in its own type.
	err = b.hireDefaultModelForRoles("", "", "")
	var roles *sessionhttp.HireDefaultModelRefusal
	if !errors.As(err, &roles) || roles.Code != "agent_model_required" || roles.Status != http.StatusBadRequest {
		t.Fatalf("roles err = %v (%+v)", err, roles)
	}
	// No settings at all: the save fails cleanly.
	if err := (&ServerBuilder{}).saveHireDefaultModel("claude", "claude-sonnet-5-5", ""); err == nil {
		t.Fatal("a builder without settings cannot save a default")
	}
}
