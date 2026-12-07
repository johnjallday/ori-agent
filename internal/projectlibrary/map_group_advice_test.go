package projectlibrary

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
)

func TestManagerRun_TreeScanCanAdviseGroupingWithoutSelectingAParent(t *testing.T) {
	f := newRunFixture(t)
	f.noSheet = true
	ctx := t.Context()
	doc := f.doc(t)
	root := doc.Roots[0]
	for _, song := range []string{"North", "South"} {
		dir := filepath.Join(f.tree.root, "Shared folder", song)
		if err := os.MkdirAll(dir, 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, song+".rpp"), []byte("song"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	review, err := f.roots.ReviewTreeScan(f.scope, root.ID, doc.Revision)
	if err != nil {
		t.Fatal(err)
	}
	scan, _, err := f.roots.CommitTreeScan(ctx, f.scope, root.ID, review.Token, "review-for-groups")
	if err != nil {
		t.Fatal(err)
	}
	doc = f.doc(t)
	peers := scanGroupPeers(doc, scan.ID)
	if len(peers) != 1 {
		t.Fatalf("unexpected grouping candidates: %v", peers)
	}
	for section, ids := range peers {
		entry := sessionEntry(doc, ids[0])
		reason := "Keep the songs from this folder together so they are easier to find on the Map."
		f.chat.steps = []func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error){callTools(toolCall("1", "home_library_propose_project_review", map[string]any{"entry_id": entry.ID, "entry_revision": entry.Revision, "reason": "Consider this song.", "group_reason": reason, "request_key": "scan-review-place"}))}
		before, _ := f.file.List()
		run, err := f.runner.Run(ctx, f.scope.HomeID, scan.ID)
		if err != nil || run.Proposals != 1 {
			t.Fatal(run, err)
		}
		prompt := f.chat.requests[0].Messages[0].Content
		if !strings.Contains(prompt, "group_reason") || strings.Contains(prompt, f.tree.root) {
			t.Fatal("missing grouping instruction or leaked path")
		}
		page, err := f.library.ListManagerProposals(f.scope)
		if err != nil || len(page.Rows) != 1 {
			t.Fatal(page, err)
		}
		row := page.Rows[0]
		a := row.Proposal.GroupAdvice
		if a == nil || a.Section != section || a.Reason != reason || row.Status != "ready" || row.Proposal.AgentName == "" {
			t.Fatalf("lost grouping advice: %+v %+v", row, a)
		}
		after, _ := f.file.List()
		if len(after) != len(before) {
			t.Fatal("advice created a group")
		}
	}
}
