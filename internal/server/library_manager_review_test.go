package server

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The review turn resolves the Manager's model the way chat does: an explicit
// provider wins, a few namespaces are unambiguous, and an empty provider is
// never assumed to be OpenAI.
func TestLibraryManagerProviderName_MatchesChatResolution(t *testing.T) {
	for _, tc := range []struct{ provider, model, want string }{
		{"anthropic", "claude-sonnet-5-5", "claude"},
		{"OpenAI", "gpt-4o", "openai"},
		{"claude_code", "", "claude_code"},
		{"", "claude-haiku-4-5", "claude"},
		{"", "gemini-2.5-pro", "gemini"},
		{"", "gpt-4o", ""},
		{"", "", ""},
		{"mystery", "gpt-4o", ""},
	} {
		if got := libraryManagerProviderName(tc.provider, tc.model, nil); got != tc.want {
			t.Fatalf("provider %q model %q: got %q, want %q", tc.provider, tc.model, got, tc.want)
		}
	}
}

// Claude Code round-trips Ori's tools through the brokered protocol, so a
// Manager on it is a model for the review turn. A provider that cannot call
// tools still is not.
func TestLibraryManagerModel_ClaudeCodeManagerIsAModel(t *testing.T) {
	store := workspace.NewInMemoryStore()
	if err := store.SaveWorkspaceAgent("home", "Manager", &agent.Agent{Settings: types.Settings{Provider: "claude_code", Model: "sonnet"}}); err != nil {
		t.Fatal(err)
	}
	factory := llm.NewFactory()
	factory.Register("claude_code", &llm.ClaudeCodeProvider{})
	b := &ServerBuilder{workspaceStore: store, llmFactory: factory}

	chat, model, err := b.libraryManagerModel(context.Background(), "home", "Manager")
	if err != nil || chat == nil || model != "sonnet" {
		t.Fatalf("claude_code Manager was not a model: chat=%v model=%q err=%v", chat != nil, model, err)
	}

	factory.Register("claude_code", &capturingChatProvider{})
	if chat, _, err := b.libraryManagerModel(context.Background(), "home", "Manager"); chat != nil || !errors.Is(err, projectlibrary.ErrNoManagerModel) {
		t.Fatalf("a tool-free provider became a Manager model: %v", err)
	}
}

func TestLibraryManagerModel_WithoutStoresReportsNoModel(t *testing.T) {
	b := &ServerBuilder{}
	if chat, model, err := b.libraryManagerModel(context.Background(), "home", "Manager"); chat != nil || model != "" ||
		!errors.Is(err, projectlibrary.ErrNoManagerModel) {
		t.Fatalf("unconfigured host produced a model: %q %v", model, err)
	}
	if tools := b.libraryManagerReviewTools(projectlibrary.ManagerAuthority{HomeID: "home"}); tools != nil {
		t.Fatalf("unconfigured host produced tools: %d", len(tools))
	}
}

// The turn after a scan reads the Home's own rules with chat's reader, against
// this computer's approval record: a rule waiting here, or another
// workspace's rule, is never among them. Without folders the turn has none.
func TestLibraryManagerRules_TheHomesApprovedRulesOnly(t *testing.T) {
	workspace.SetRuleApprovals(workspace.NewRuleApprovals(filepath.Join(t.TempDir(), "workspace_rules.json")))
	t.Cleanup(func() { workspace.SetRuleApprovals(nil) })
	folders, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = folders.Close() })
	home := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Music Production Home"})
	song := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "A song"})
	for _, ws := range []*workspace.Workspace{home, song} {
		if err := folders.Save(ws); err != nil {
			t.Fatal(err)
		}
	}
	memory := workspace.NewMemoryStore(folders)
	add := func(id, text string) {
		view, err := memory.RuleView(id)
		if err != nil {
			t.Fatal(err)
		}
		if err := memory.AddRule(id, view.Revision, text); err != nil {
			t.Fatal(err)
		}
	}
	add(home.ID, "Leave the folder Live sets out of this Home's songs.")
	add(song.ID, "A song's own rule.")
	folder, _ := folders.GetFolderPath(home.ID)
	raw, _ := os.ReadFile(filepath.Join(folder, workspace.MemoryFileName))
	raw = append(raw, []byte("- [rule, 2026-12-02, owner:abcdefabcdef] Approved on another computer.\n")...)
	if err := os.WriteFile(filepath.Join(folder, workspace.MemoryFileName), raw, 0o600); err != nil {
		t.Fatal(err)
	}

	b := &ServerBuilder{workspaceFileStore: folders}
	rules, err := b.libraryManagerRules(home.ID)
	if err != nil || len(rules) != 1 || rules[0] != "Leave the folder Live sets out of this Home's songs." {
		t.Fatalf("rules = %q, %v", rules, err)
	}
	if rules, err := (&ServerBuilder{}).libraryManagerRules(home.ID); err == nil || len(rules) != 0 {
		t.Fatalf("without folders: %q, %v", rules, err)
	}
}
