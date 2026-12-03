package chathttp

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestConversationRuleToolOnlyQueuesForThisWorkspace(t *testing.T) {
	workspace.SetRuleApprovals(workspace.NewRuleApprovals(filepath.Join(t.TempDir(), "approvals")))
	t.Cleanup(func() { workspace.SetRuleApprovals(nil) })
	p, fs := newMemoryToolProvider(t)
	store := workspace.NewMemoryStore(fs)
	call := func(text string) error {
		_, err := p.memoryProposeRuleTool().Call(context.Background(), fmt.Sprintf(`{"text":%q,"reason":"owner correction","workspace_id":"other"}`, text))
		return err
	}
	for i := range workspace.MaxPendingRules {
		if err := call(fmt.Sprint("Archive ", i)); err != nil {
			t.Fatal(err)
		}
	}
	if err := call("extra"); !errors.Is(err, workspace.ErrProposalFull) {
		t.Fatal(err)
	}
	pending, _ := store.RuleProposals(p.workspaceID)
	if len(pending) != 10 {
		t.Fatal(pending)
	}
	if raw, err := store.ReadRaw(p.workspaceID); raw != "" || err != nil {
		t.Fatal(raw, err)
	}
	if err := store.DismissRuleProposal(p.workspaceID, pending[0].ID); err != nil {
		t.Fatal(err)
	}
	if err := call(pending[0].Text); !errors.Is(err, workspace.ErrProposalIgnored) {
		t.Fatal(err)
	}
	if err := call(pending[1].Text); !errors.Is(err, workspace.ErrProposalIgnored) {
		t.Fatal(err)
	}
	edit := "A reviewed line"
	if err := store.AcceptRuleProposals(p.workspaceID, workspace.MemoryRevision(""), "", "", []string{pending[1].ID}, &edit); err != nil {
		t.Fatal(err)
	}
	if rules, err := store.ApprovedRules(p.workspaceID); len(rules) != 1 || rules[0] != edit || err != nil {
		t.Fatal(rules, err)
	}
}
