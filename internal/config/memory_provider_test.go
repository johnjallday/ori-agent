package config

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestMemoryChoicesPersistIndependentlyAndFailClosed(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	m := NewManager(path)
	if err := m.Load(); err != nil {
		t.Fatal(err)
	}
	if m.AllowsMemory("openai") || m.AllowsMemory("") {
		t.Fatal("implicit approval")
	}
	if err := m.SaveDefaultModel("openai", "gpt", "", &MemoryDecision{Allowed: true}); err != nil {
		t.Fatal(err)
	}
	if err := m.SaveDefaultModel("claude", "sonnet", "", &MemoryDecision{Allowed: true, DefaultProvider: "openai", DefaultModel: "gpt"}); err != nil {
		t.Fatal(err)
	}
	off := MemoryDecision{DefaultProvider: "claude", DefaultModel: "sonnet", Previous: true}
	if !m.AllowsMemory("Anthropic") || m.AllowsMemory("claude_code") {
		t.Fatal("recipient mismatch")
	}
	if err := m.SaveMemoryDecision("claude", off); err != nil {
		t.Fatal(err)
	}
	if err := m.SaveMemoryDecision("claude", off); !errors.Is(err, ErrMemoryDecisionChanged) {
		t.Fatal(err)
	}
	stale := m.Get()
	stale.ApprovedMemory["claude"] = true
	if err := m.Update(stale); err != nil {
		t.Fatal(err)
	}
	if err := m.Save(); err != nil {
		t.Fatal(err)
	}
	again := NewManager(path)
	if err := again.Load(); err != nil {
		t.Fatal(err)
	}
	if !again.AllowsMemory("openai") || again.AllowsMemory("claude") || again.AllowsMemory("unknown") {
		t.Fatal("choice lost across restart")
	}
	again.filePath = t.TempDir()
	if err := again.SaveDefaultModel("openai", "other", "", &off); err == nil {
		t.Fatal("expected failed save")
	}
	if provider, model := again.GetSystemModel(); provider != "claude" || model != "sonnet" || !again.AllowsMemory("openai") {
		t.Fatal("failed save published")
	}
	if err := os.WriteFile(path, []byte(`{"approved_memory":{"openai":true,"claude":"invalid"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := m.Load(); err == nil || m.AllowsMemory("openai") {
		t.Fatal("partially read permissions")
	}
}
