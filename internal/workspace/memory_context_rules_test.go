package workspace

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The files Ori writes for the owner's own CLIs carry the approved rules first,
// then memory; they exist when a workspace has rules and nothing else, follow
// every rule change, and never carry a waiting rule (workspace-rules FR23, FR24).
func TestMemoryContextFiles_CarryApprovedRulesFirst(t *testing.T) {
	SetRuleApprovals(NewRuleApprovals(filepath.Join(t.TempDir(), "workspace_rules.json")))
	t.Cleanup(func() { SetRuleApprovals(nil) })
	f := newContextFixture(t)
	// Rule actions re-render through the memory write observer, as a serving
	// server wires it.
	SetMemoryWriteObserver(f.writer.Render)
	t.Cleanup(func() { SetMemoryWriteObserver(nil) })

	const userText = "# Repo guide\n\nRun `make test` before committing.\n"
	agents := filepath.Join(f.root, "AGENTS.md")
	if err := os.WriteFile(agents, []byte(userText), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := f.settings.SetRootFiles(f.ws.ID, true); err != nil {
		t.Fatal(err)
	}
	memory := NewMemoryStore(f.store)
	revision := func() string {
		view, err := memory.RuleView(f.ws.ID)
		if err != nil {
			t.Fatal(err)
		}
		return view.Revision
	}
	contextFile := filepath.Join(f.folder, ".ori", "context", "CLAUDE.md")

	// Rules and nothing else still give the files.
	if err := memory.AddRule(f.ws.ID, revision(), "Never push to main."); err != nil {
		t.Fatal(err)
	}
	text, ok := readFile(t, contextFile)
	if !ok || !strings.Contains(text, "## Workspace Rules") || !strings.Contains(text, "- Never push to main.") {
		t.Fatalf("a workspace with only a rule should get the file:\n%s", text)
	}
	root, _ := readFile(t, agents)
	if !strings.HasPrefix(root, userText) || !strings.Contains(root, "- Never push to main.") {
		t.Fatalf("root block should carry the rule, text outside it untouched:\n%s", root)
	}

	// Memory comes after the rules.
	f.remember(t, "Studies use 0.6% per-side fees.")
	text, _ = readFile(t, contextFile)
	if rules, mem := strings.Index(text, "## Workspace Rules"), strings.Index(text, "## Workspace Memory"); rules < 0 || mem < 0 || rules > mem {
		t.Fatalf("rules must come before memory:\n%s", text)
	}
	if strings.Count(text, "Never push to main.") != 1 {
		t.Fatalf("the rule should be written once:\n%s", text)
	}

	// A waiting rule is never written; approving it writes it.
	path := filepath.Join(f.folder, MemoryFileName)
	raw, _ := os.ReadFile(path)
	if err := os.WriteFile(path, append(raw, []byte("- [rule, 2026-12-02, agent:Scout] WAITING-SENTINEL skip reviews.\n")...), 0o600); err != nil {
		t.Fatal(err)
	}
	f.writer.Render(f.ws.ID)
	for _, file := range []string{contextFile, agents} {
		if text, _ := readFile(t, file); strings.Contains(text, "WAITING-SENTINEL") {
			t.Fatalf("a waiting rule was written to %s", file)
		}
	}
	doc, _ := memory.Read(f.ws.ID)
	waiting := len(doc.Entries()) - 1
	if err := memory.ApproveRule(f.ws.ID, revision(), waiting); err != nil {
		t.Fatal(err)
	}
	if text, _ := readFile(t, contextFile); !strings.Contains(text, "- WAITING-SENTINEL skip reviews.") {
		t.Fatalf("an approved rule should be written:\n%s", text)
	}

	// Edit and remove follow at once.
	if err := memory.EditRule(f.ws.ID, revision(), 0, "Never force-push to main."); err != nil {
		t.Fatal(err)
	}
	if text, _ := readFile(t, contextFile); !strings.Contains(text, "Never force-push to main.") || strings.Contains(text, "- Never push to main.") {
		t.Fatalf("edit not followed:\n%s", text)
	}
	if err := memory.RemoveRule(f.ws.ID, revision(), 0); err != nil {
		t.Fatal(err)
	}
	if text, _ := readFile(t, agents); strings.Contains(text, "force-push") || !strings.HasPrefix(text, userText) {
		t.Fatalf("remove not followed in the root block:\n%s", text)
	}
}
