package workspacerun

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A native CLI run carries the workspace's rules and its goal's Boundaries,
// before memory and the user prompt; memory carries no rule line
// (workspace-rules FR1, FR10, FR13).
func TestNativeCLIRunPromptCarriesRulesAndBoundaries(t *testing.T) {
	workspace.SetRuleApprovals(workspace.NewRuleApprovals(filepath.Join(t.TempDir(), "workspace_rules.json")))
	t.Cleanup(func() { workspace.SetRuleApprovals(nil) })
	folders, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Repo"})
	ws.Mission = "## Outcome\nShip the app.\n\n## Boundaries\nNever push to main."
	if err := folders.Save(ws); err != nil {
		t.Fatal(err)
	}
	memory := workspace.NewMemoryStore(folders)
	if err := memory.Append(ws.ID, workspace.MemoryEntry{Type: workspace.MemoryTypeFact, Date: "2026-12-01", Provenance: "user", Text: "Tests run with make test."}); err != nil {
		t.Fatal(err)
	}
	view, _ := memory.RuleView(ws.ID)
	if err := memory.AddRule(ws.ID, view.Revision, "End every reply with DONE."); err != nil {
		t.Fatal(err)
	}

	executor := NewNativeCLIExecutor(nil)
	executor.SetWorkspaceFolderResolver(folders)
	run := &Run{ID: "run-1", WorkspaceID: ws.ID, Prompt: "Fix the build."}
	prompt := BuildRunExecutionPrompt(run, executor.renderStandingSection(run), executor.renderMemorySection(run))

	rules := strings.Index(prompt, "## Workspace Rules")
	boundaries := strings.Index(prompt, "## Boundaries — ")
	memorySection := strings.Index(prompt, "## Workspace Memory")
	user := strings.Index(prompt, "## User Prompt")
	if rules < 0 || boundaries < 0 || memorySection < 0 || user < 0 || !(rules < boundaries && boundaries < memorySection && memorySection < user) {
		t.Fatalf("sections missing or out of order:\n%s", prompt)
	}
	if !strings.Contains(prompt, "- End every reply with DONE.") || !strings.Contains(prompt, "Never push to main.") {
		t.Fatalf("rule or Boundaries text missing:\n%s", prompt)
	}
	if strings.Count(prompt, "End every reply with DONE.") != 1 {
		t.Fatalf("the rule leaked into memory:\n%s", prompt)
	}
	// Without rules or a workspace the contract is as before.
	if got := BuildRunExecutionPrompt(&Run{ID: "r", Prompt: "x"}, "", ""); strings.Contains(got, "Rules") {
		t.Fatalf("empty sections added text:\n%s", got)
	}
}
