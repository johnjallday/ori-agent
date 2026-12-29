package server

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/vault"
)

func TestWelcomePlannerReviewsCodexWithoutAPIOrToolFallback(t *testing.T) {
	home := t.TempDir()
	t.Setenv("CODEX_HOME", home)
	t.Setenv("PATH", home+string(os.PathListSeparator)+os.Getenv("PATH"))
	write := func(name, data string, mode os.FileMode) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(home, name), []byte(data), mode); err != nil {
			t.Fatal(err)
		}
	}
	write("codex", `#!/bin/sh
set -eu
case "$1" in
  features) printf 'shell_tool stable true\nunified_exec stable true\n'; exit 0 ;;
  debug) printf '{"models":[{"slug":"test-model"}]}'; exit 0 ;;
  exec) ;;
  *) exit 1 ;;
esac
case "$*" in *'--sandbox read-only'*'--ephemeral'*'--disable shell_tool'*'--model test-model'*) ;; *) exit 1 ;; esac
while [ "$1" != '--output-last-message' ]; do shift; done
input=$(tr -d '\n')
[ "$input" = 'User:seed swap' ] || exit 1
printf '{"question":"Where?","options":["Park","Library"]}' > "$2"
`, 0700)
	b, id := suggestionLeadWith(t, types.Settings{Provider: "codex", Model: "test-model", ReasoningEffort: "low"})
	blocked := func(reason string) {
		t.Helper()
		m := b.welcomePlanner(id, "Avery")
		if m.Send != nil || !strings.Contains(m.Reason, reason) {
			t.Fatalf("wanted refusal for %q, got %q", reason, m.Reason)
		}
	}
	b.llmFactory.Register("codex", &isolatedCLIProvider{})
	blocked("installation")
	p, err := llm.NewCodexProvider()
	if err != nil {
		t.Fatal(err)
	}
	b.llmFactory.Register("codex", p)
	write("auth.json", `{"auth_mode":"apikey"}`, 0600)
	blocked("subscription")
	write("auth.json", `{"tokens":{"access_token":"fixture"}}`, 0600)
	m := b.welcomePlanner(id, "Avery")
	if !m.CodexCLI || m.Model != "test-model" || m.Send == nil || m.Pin == "" || !strings.Contains(m.Provider, "Codex CLI") {
		t.Fatal("missing Codex review")
	}
	reply, err := m.Send(t.Context(), "interview", "seed swap")
	if err != nil || !strings.Contains(reply, "Where?") {
		t.Fatalf("isolated turn: %q, %v", reply, err)
	}
	a, ok, err := b.workspaceStore.GetWorkspaceAgent(id, "Avery")
	if err != nil || !ok {
		t.Fatal("missing manager")
	}
	a.Settings.ReasoningEffort = "high"
	if next := b.welcomePlanner(id, "Avery"); next.Pin == m.Pin {
		t.Fatal("effort change did not invalidate the review")
	}
	a.Settings.MaxOutputTokens = 500
	blocked("token limit")
	a.Settings.MaxOutputTokens = 0
	write("AGENTS.md", "global instructions", 0600)
	blocked("AGENTS.md")
}

func TestWelcomePlannerUsesOnlyTheManagersReviewedDestinationAndText(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var req struct {
			Model    string
			Messages []struct{ Role, Content string }
			Tools    []json.RawMessage
			Max      int `json:"max_tokens"`
		}
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.Model != "local" || req.Max != 500 || len(req.Tools) != 0 || len(req.Messages) != 2 || req.Messages[0].Role != "system" || req.Messages[0].Content != "interview" || req.Messages[1].Role != "user" || req.Messages[1].Content != "goal" {
			t.Errorf("unexpected disclosure: %+v", req)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"answer"},"finish_reason":"stop"}]}`)
	}))
	defer srv.Close()
	b, id := suggestionLeadWith(t, types.Settings{Provider: "lmstudio", Model: "local", MaxOutputTokens: 500})
	b.llmFactory.Register("lmstudio", llm.NewLMStudioProvider(llm.ProviderConfig{BaseURL: srv.URL}))
	planner := b.welcomePlanner(id, "Avery")
	if planner.Send == nil || planner.Pin == "" || !strings.Contains(planner.Provider, srv.URL) || calls.Load() != 0 {
		t.Fatal("invalid preview or sent prematurely")
	}
	if reply, err := planner.Send(t.Context(), "interview", "goal"); err != nil || reply != "answer" || calls.Load() != 1 {
		t.Fatalf("reply %q: %v", reply, err)
	}
	if b.welcomePlanner(id, "Someone else").Send != nil {
		t.Fatal("used another definition")
	}
	a, _, err := b.workspaceStore.GetWorkspaceAgent(id, "Avery")
	if err != nil {
		t.Fatal(err)
	}
	a.Status = types.AgentStatusDisabled
	if b.welcomePlanner(id, "Avery").Send != nil {
		t.Fatal("used a disabled manager")
	}
}

func TestDocumentsPlannerTracksDefaultOnlyForTheLiveWorkspaceCopy(t *testing.T) {
	b, id := suggestionLeadWith(t, types.Settings{})
	b.configManager = config.NewManagerWithSecretStore(filepath.Join(t.TempDir(), "settings.json"), vault.NewMemorySecretStore())
	b.llmFactory.Register("lmstudio", llm.NewLMStudioProvider(llm.ProviderConfig{BaseURL: "http://127.0.0.1:1234"}))
	if b.documentsPlanner(id, "Avery").Send != nil {
		t.Fatal("guessed a default model")
	}
	if err := b.configManager.SetSystemModel("lmstudio", "local"); err != nil {
		t.Fatal(err)
	}
	if p := b.documentsPlanner(id, "Avery"); p.Send == nil || p.Pin == "" || p.Model != "local" || !strings.Contains(p.Provider, "127.0.0.1:1234") {
		t.Fatal("default unavailable")
	}
	a, _, err := b.workspaceStore.GetWorkspaceAgent(id, "Avery")
	if err != nil {
		t.Fatal(err)
	}
	a.Settings = types.Settings{Provider: "lmstudio", Model: "specific"}
	if b.documentsPlanner(id, "Avery").Model != "specific" {
		t.Fatal("ignored explicit selection")
	}
	a.Status = types.AgentStatusDisabled
	if b.documentsPlanner(id, "Avery").Send != nil || b.documentsPlanner(id, "Another").Send != nil {
		t.Fatal("accepted disabled or missing copy")
	}
}
