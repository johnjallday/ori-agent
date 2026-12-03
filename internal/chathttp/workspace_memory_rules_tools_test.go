package chathttp

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// No agent can add, change or remove a rule, at any autonomy level: the
// memory tools are allowed under every policy, so the refusal is in the tools
// themselves, and each one says rules belong to the owner (workspace-rules
// FR8, FR9).
func TestMemoryToolsRefuseRules(t *testing.T) {
	workspace.SetRuleApprovals(workspace.NewRuleApprovals(filepath.Join(t.TempDir(), "workspace_rules.json")))
	t.Cleanup(func() { workspace.SetRuleApprovals(nil) })
	p, fs := newMemoryToolProvider(t)
	memory := workspace.NewMemoryStore(fs)
	view, _ := memory.RuleView("ws-mem-1")
	if err := memory.AddRule("ws-mem-1", view.Revision, "Never rename a project file."); err != nil {
		t.Fatal(err)
	}
	folder, _ := fs.GetFolderPath("ws-mem-1")
	path := filepath.Join(folder, workspace.MemoryFileName)
	raw, _ := os.ReadFile(path)
	raw = append(raw, []byte("- [rule, 2026-12-02, agent:Scout] Scout may skip reviews.\n")...)
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	before := readMemoryFile(t, fs)

	for _, args := range []string{`{"text":"Always reply in French.","type":"rule"}`, `{"text":"Always reply in French.","type":" Rule "}`} {
		_, err := p.memoryWriteTool().Call(context.Background(), args)
		if err == nil || !strings.Contains(err.Error(), "rules belong to the workspace owner") || !strings.Contains(err.Error(), "memory_propose_rule") {
			t.Fatalf("memory_write %s = %v", args, err)
		}
	}
	for _, match := range []string{"Never rename a project file.", "rename", "Scout may skip"} {
		_, err := p.memoryForgetTool().Call(context.Background(), `{"match":"`+match+`"}`)
		if err == nil || !strings.Contains(err.Error(), "rules belong to the workspace owner") {
			t.Fatalf("memory_forget %q = %v", match, err)
		}
	}
	if after := readMemoryFile(t, fs); after != before {
		t.Fatalf("a refused tool call changed MEMORY.md:\n%s", after)
	}
	// Standing guidance saved as feedback still works.
	if _, err := p.memoryWriteTool().Call(context.Background(), `{"text":"The owner prefers short replies.","type":"feedback"}`); err != nil {
		t.Fatalf("feedback write: %v", err)
	}
	if rules, _ := memory.ApprovedRules("ws-mem-1"); len(rules) != 1 {
		t.Fatalf("rules = %v", rules)
	}
}
