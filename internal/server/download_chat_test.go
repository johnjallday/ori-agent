package server

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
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
	instructions := inboxInstructions
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Model    string
			Messages []struct{ Role, Content string }
			Tools    []json.RawMessage
			Max      int `json:"max_tokens"`
		}
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.Model != "local" || req.Max != 500 || len(req.Tools) != 0 || len(req.Messages) != 2 || req.Messages[0].Role != "system" || req.Messages[0].Content != instructions || req.Messages[1].Role != "user" || req.Messages[1].Content != payload {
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
	// A draft is the same bounded turn, with instructions of its own.
	instructions = draftInstructions
	if answer, err := m.Draft(t.Context(), payload); err != nil || answer != "answer" {
		t.Fatalf("draft %q, %v", answer, err)
	}
}

func TestInboxModelShowsOnlyTheActiveWorkspacePortrait(t *testing.T) {
	b, id := suggestionLead(t, "lmstudio", "local")
	b.llmFactory.Register("lmstudio", llm.NewLMStudioProvider(llm.ProviderConfig{BaseURL: "http://127.0.0.1:1234"}))
	ag, ok, err := b.workspaceStore.GetWorkspaceAgent(id, "Avery")
	if err != nil || !ok {
		t.Fatal("missing agent")
	}
	ag.WorkspaceLocalConfigID = "private-id"
	ag.Appearance = types.NewAgentAppearance()
	ag.Appearance.SetUpload("private.png")
	ag.Appearance.SetCharacter("operations-keeper", 1)
	ag.Appearance.Mode = types.AppearanceModeCharacter
	setup := b.inboxModel(id, "Avery").Setup
	if setup == nil || setup.Appearance.CharacterCatalogID() != "operations-keeper" || setup.Appearance.Uploaded != nil || setup.AppearanceWorkspaceID != "" {
		t.Fatal("wrong character or inactive upload disclosed")
	}
	ag.Appearance.Mode = types.AppearanceModeUploaded
	setup = b.inboxModel(id, "Avery").Setup
	if setup == nil || setup.Appearance.UploadedImage() != "private.png" || setup.Appearance.Character != nil || setup.AppearanceWorkspaceID != id {
		t.Fatal("workspace upload did not keep its owner")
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
		if m.Send == nil || !m.AppDefault || m.Model != "local" || m.Setup == nil || m.Setup.Reason != "" || m.Setup.ProviderID != "lmstudio" || !slices.Equal(m.Setup.Providers, []string{"lmstudio"}) {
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

func TestInboxModelApprovesOnlyIsolatedUncappedCodex(t *testing.T) {
	home := t.TempDir()
	t.Setenv("CODEX_HOME", home)
	t.Setenv("PATH", home+string(os.PathListSeparator)+os.Getenv("PATH"))
	if err := os.WriteFile(filepath.Join(home, "auth.json"), []byte(`{"tokens":{"access_token":"fixture"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "codex"), []byte("#!/bin/sh\n[ \"$1\" = features ] || exit 1\necho 'shell_tool stable true'\necho 'unified_exec stable true'\n"), 0700); err != nil {
		t.Fatal(err)
	}
	p, err := llm.NewCodexProvider()
	if err != nil {
		t.Fatal(err)
	}
	b, id := suggestionLead(t, "codex", "gpt-6.3-astra")
	b.llmFactory.Register("codex", p)
	m := b.inboxModel(id, "Avery")
	if m.Send == nil || !m.CodexCLI || m.Model != "gpt-6.3-astra" || m.AppDefault || m.Pin == "" || !slices.Contains(m.Setup.Providers, "codex") {
		t.Fatal("did not offer the reviewed CLI")
	}
	ag, ok, err := b.workspaceStore.GetWorkspaceAgent(id, "Avery")
	if err != nil || !ok {
		t.Fatal("missing agent")
	}
	ag.Settings.MaxOutputTokens = 500
	m = b.inboxModel(id, "Avery")
	if m.Send != nil || !strings.Contains(m.Setup.Reason, "token limit") || slices.Contains(m.Setup.Providers, "codex") {
		t.Fatal("ignored a configured output budget")
	}
	ag.Settings = types.Settings{}
	b.configManager = config.NewManagerWithSecretStore(filepath.Join(t.TempDir(), "settings.json"), vault.NewMemorySecretStore())
	if err := b.configManager.SetSystemModel("codex", "gpt-6.3-astra"); err != nil {
		t.Fatal(err)
	}
	m = b.inboxModel(id, "Avery")
	if m.Send == nil || !m.CodexCLI || !m.AppDefault {
		t.Fatal("did not disclose the app default")
	}
	if err := os.WriteFile(filepath.Join(home, "AGENTS.md"), []byte("not for Inbox"), 0600); err != nil {
		t.Fatal(err)
	}
	m = b.inboxModel(id, "Avery")
	if m.Send != nil || !strings.Contains(m.Setup.Reason, "AGENTS.md") || slices.Contains(m.Setup.Providers, "codex") {
		t.Fatal("offered Codex with global instructions")
	}
}

func TestInboxModelRejectsUntrustedCLIsAndUnreviewedDestinations(t *testing.T) {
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
