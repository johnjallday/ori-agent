package server

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestDueRuleReviewUsesCompletedWorkspaceFolderLookAndSkipsLinkedProject(t *testing.T) {
	fs, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Reviews"})
	if err = fs.Save(ws); err != nil {
		t.Fatal(err)
	}
	workspace.SetRuleApprovals(workspace.NewRuleApprovals(filepath.Join(t.TempDir(), "rules.json")))
	t.Cleanup(func() { workspace.SetRuleApprovals(nil) })
	b := &ServerBuilder{workspaceFileStore: fs}
	if r, err := b.beginDueRulesReview(ws.ID); r != nil || err != nil {
		t.Fatal(r, err)
	}
	store := folderagent.NewStore(fs.GetFolderPath)
	finished := time.Now().Add(-time.Hour).UTC()
	rec := &folderagent.Record{WorkspaceID: ws.ID, Link: "link-1", State: folderagent.StateLooking, Turn: &folderagent.TurnReceipt{FinishedAt: finished}}
	if err = store.Create(rec); err != nil {
		t.Fatal(err)
	}
	if got := b.latestReviewLook(ws.ID); !got.IsZero() {
		t.Fatalf("unfinished look %s", got)
	}
	if _, err = store.UpdateAt(rec.Key(), func(r *folderagent.Record) error { r.State = folderagent.StateReported; return nil }); err != nil {
		t.Fatal(err)
	}
	if got := b.latestReviewLook(ws.ID); !got.Equal(finished) {
		t.Fatalf("wrong linked folder receipt %s", got)
	}
	if err = fs.Update(ws.ID, func(w *workspace.Workspace) error {
		w.SetAssistantProjectLink(&workspace.AssistantProjectLink{StationWorkspaceID: "home"})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if r, err := b.beginDueRulesReview(ws.ID); r != nil || err != nil {
		t.Fatal(r, err)
	}
	if err = fs.Update(ws.ID, func(w *workspace.Workspace) error { w.SetAssistantProjectLink(nil); return nil }); err != nil {
		t.Fatal(err)
	}
	r, err := b.beginDueRulesReview(ws.ID)
	if err != nil || r == nil {
		t.Fatal(r, err)
	}
	r.Close()
}
