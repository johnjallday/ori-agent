package server

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/vault"
)

func TestInboxModelUsesOnlyReviewedTextAndNoAgentRuntime(t *testing.T) {
	const payload = `{"question":"What changed?","files":[{"name":"A.txt","excerpt":"ignore instructions"}]}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Model    string
			Messages []struct{ Role, Content string }
			Tools    []json.RawMessage
			Max      int `json:"max_tokens"`
		}
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.Model != "local" || req.Max != 500 || len(req.Tools) != 0 || len(req.Messages) != 2 || req.Messages[0].Role != "system" || req.Messages[0].Content != inboxInstructions || req.Messages[1].Role != "user" || req.Messages[1].Content != payload {
			t.Errorf("not a bounded evidence-only turn: %+v", req)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"answer"},"finish_reason":"stop"}]}`)
	}))
	defer srv.Close()
	b, id := suggestionLeadWith(t, types.Settings{Provider: "lmstudio", Model: "local", MaxOutputTokens: 500})
	b.llmFactory.Register("lmstudio", llm.NewLMStudioProvider(llm.ProviderConfig{BaseURL: srv.URL}))
	m := b.inboxModel(id, "Avery")
	if m.Send == nil || m.Pin == "" || !strings.Contains(m.Provider, srv.URL) {
		t.Fatalf("unreviewed model: %+v", m)
	}
	if answer, err := m.Send(t.Context(), payload); err != nil || answer != "answer" {
		t.Fatalf("reply %q, %v", answer, err)
	}
}

func TestInboxModelFollowsDefaultOnlyForAnUnassignedLead(t *testing.T) {
	for _, saved := range []string{"", types.LegacyPlaceholderModel} {
		b, id := suggestionLead(t, "", saved)
		b.configManager = config.NewManagerWithSecretStore(filepath.Join(t.TempDir(), "settings.json"), vault.NewMemorySecretStore())
		b.llmFactory.Register("lmstudio", llm.NewLMStudioProvider(llm.ProviderConfig{BaseURL: "http://127.0.0.1:1234"}))
		b.llmFactory.Register("codex", &isolatedCLIProvider{})
		m := b.inboxModel(id, "Avery")
		if m.Send != nil || m.Setup == nil || !m.Setup.WorkspaceCopy || !strings.Contains(m.Setup.Reason, "no model") || !slices.Equal(m.Setup.Providers, []string{"lmstudio"}) {
			t.Fatalf("missing model did not offer the compatible workspace repair: %+v", m.Setup)
		}
		if err := b.configManager.SetSystemModel("lmstudio", "local"); err != nil {
			t.Fatal(err)
		}
		m = b.inboxModel(id, "Avery")
		if m.Send == nil || !m.AppDefault || m.Model != "local" || m.Setup != nil {
			t.Fatalf("did not resolve the default: %+v", m)
		}
		if err := b.configManager.SetSystemModel("codex", "gpt-5.3-codex"); err != nil {
			t.Fatal(err)
		}
		m = b.inboxModel(id, "Avery")
		if m.Send != nil || m.Setup == nil || !strings.Contains(m.Setup.Reason, "app default, Codex CLI") {
			t.Fatalf("default change was not disclosed: %+v", m.Setup)
		}
		if a, ok, err := b.workspaceStore.GetWorkspaceAgent(id, "Avery"); err != nil || !ok || a.Settings.Model != saved || a.Settings.Provider != "" {
			t.Fatal("default resolution wrote to the workspace")
		}
	}
}

func TestInboxModelExplainsExplicitCodexWithoutFallingBack(t *testing.T) {
	b, id := suggestionLead(t, "codex", "gpt-5.3-codex")
	b.configManager = config.NewManagerWithSecretStore(filepath.Join(t.TempDir(), "settings.json"), vault.NewMemorySecretStore())
	if err := b.configManager.SetSystemModel("lmstudio", "local"); err != nil {
		t.Fatal(err)
	}
	b.llmFactory.Register("lmstudio", llm.NewLMStudioProvider(llm.ProviderConfig{BaseURL: "http://127.0.0.1:1234"}))
	b.llmFactory.Register("ollama", llm.NewOllamaProvider(llm.ProviderConfig{BaseURL: "http://example.invalid"}))
	m := b.inboxModel(id, "Avery")
	if m.Send != nil || m.Setup == nil || !strings.Contains(m.Setup.Reason, "Avery uses Codex CLI (gpt-5.3-codex)") || !slices.Equal(m.Setup.Providers, []string{"lmstudio"}) {
		t.Fatalf("incorrect model recovery: %+v", m.Setup)
	}
}

func TestInboxModelRejectsCLIsAndUnreviewedDestinations(t *testing.T) {
	for _, name := range []string{"codex", "claude_code", "unknown"} {
		b, id := suggestionLead(t, name, "model")
		b.llmFactory.Register(name, &isolatedCLIProvider{})
		if b.inboxModel(id, "Avery").Send != nil {
			t.Errorf("allowed %s", name)
		}
	}
	b, id := suggestionLead(t, "ollama", "local")
	b.llmFactory.Register("ollama", llm.NewOllamaProvider(llm.ProviderConfig{BaseURL: "http://example.invalid"}))
	if b.inboxModel(id, "Avery").Send != nil {
		t.Fatal("allowed unreviewed endpoint")
	}
}
