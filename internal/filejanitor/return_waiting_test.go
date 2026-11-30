package filejanitor

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestWaitingRetiresSelectionAndApprovalUntilExplicitReturnAndScan(t *testing.T) {
	s, root := returnFixture(t)
	agedFile(t, root, "proposal.pdf", 10)
	scanDocuments(t, s)
	v := returnView(t, s)
	f := v.Files[0]
	if !f.CanWait {
		t.Skip("filesystem has no durable birth witness")
	}
	batch, candidates, _, err := s.LatestPendingBatch("ws-1")
	if err != nil {
		t.Fatal(err)
	}
	before := editDraft(t, s, batch.ID, "select_files", func(r *ReviewDraftEdit) { r.CandidateIDs = []string{candidates[0].ID} })
	preview, err := s.PreviewMoves(PreviewRequest{WorkspaceID: "ws-1", UserID: "local", Items: moveItems(candidates, ""), ReviewRevision: before.Revision})
	if err != nil {
		t.Fatal(err)
	}
	edit := WaitingEdit{Scan: v.Scan, File: f.Key, Action: "wait", Reason: "signature"}
	update := func() error { return s.EditWaiting(t.Context(), "local", "ws-1", edit) }
	if err := update(); err != nil {
		t.Fatal(err)
	}
	if err := update(); !errors.Is(err, ErrReviewConflict) {
		t.Fatal("stale note overwrite", err)
	}
	view, err := s.ReadReviewDraft(t.Context(), "local", "ws-1", batch.ID)
	if err != nil || len(view.Choices) != 0 {
		t.Fatal(view, err)
	}
	if _, err := s.ConsumeApproval("ws-1", "local", preview.Token, planFrom(preview, candidates), batch.ID); !errors.Is(err, ErrApprovalInvalid) {
		t.Fatal("waiting retained preview", err)
	}
	report, err := s.TestScan("ws-1")
	if err != nil || report.EligibleCount != 0 || returnView(t, s).Scan != v.Scan {
		t.Fatal("test scan proposed a waiting file or changed the review", report, err)
	}
	if scanDocuments(t, s) {
		t.Fatal("unchanged waiting candidate created")
	}
	v = returnView(t, s)
	f = v.Files[0]
	if f.Reason != "signature" || f.AskAgain {
		t.Fatal(f)
	}
	edit = WaitingEdit{Scan: v.Scan, File: f.Key, Version: f.Version, Action: "return"}
	if err := update(); err != nil {
		t.Fatal(err)
	}
	state, _ := s.store.LoadScanState("ws-1")
	if len(state.PendingCandidates()) != 0 || len(state.Actions) != 0 || len(state.Skipped) != 0 {
		t.Fatal("return revived an approval, moved a file or conflated waiting with a permanent skip")
	}
	if !scanDocuments(t, s) {
		t.Fatal("explicit scan did not offer returned file")
	}
}
func TestWaitingDoesNotFollowAReplacementOrGrantChange(t *testing.T) {
	s, root := returnFixture(t)
	name := "proposal.pdf"
	agedFile(t, root, name, 10)
	scanDocuments(t, s)
	v := returnView(t, s)
	if !v.Files[0].CanWait {
		t.Skip("filesystem has no durable birth witness")
	}
	acknowledge(t, s, v)
	edit := WaitingEdit{Scan: v.Scan, File: v.Files[0].Key, Action: "wait", Reason: "client signature"}
	if err := s.EditWaiting(t.Context(), "local", "ws-1", edit); err != nil {
		t.Fatal(err)
	}
	agedFile(t, root, name, 30)
	if scanDocuments(t, s) {
		t.Fatal("changed waiting file in filing selection")
	}
	v = returnView(t, s)
	f := v.Files[0]
	if f.Change != "changed" || !f.AskAgain || f.Reason != edit.Reason {
		t.Fatal(f)
	}
	acknowledge(t, s, v)
	path := filepath.Join(root, name)
	st, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	agedFile(t, root, "replacement.pdf", 30)
	tmp := filepath.Join(root, "replacement.pdf")
	if err := os.Chtimes(tmp, st.ModTime(), st.ModTime()); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(tmp, path); err != nil {
		t.Fatal(err)
	}
	edit.Scan, edit.File, edit.Version = v.Scan, f.Key, f.Version
	if err := s.EditWaiting(t.Context(), "local", "ws-1", edit); !errors.Is(err, ErrReviewConflict) {
		t.Fatal("edited a replacement", err)
	}
	scanDocuments(t, s)
	f = returnView(t, s).Files[0]
	if f.Change != "new" || f.Reason != "" || f.AskAgain {
		t.Fatal(f)
	}
	_, err = s.store.UpdateSettings("ws-1", func(settings *JanitorSettings) error { settings.RootID = "replacement-grant"; return nil })
	if err != nil {
		t.Fatal(err)
	}
	if v, err := s.ReadReturnReview(t.Context(), "local", "ws-1"); err == nil && v.Scan != "" {
		t.Fatal("crossed grant", v)
	}
}
func TestWaitingNeverProjectsNoteOnUnknownIdentity(t *testing.T) {
	h := returnHistory{Latest: returnScan{Files: []returnFile{{Fingerprint: Fingerprint{Name: "a.pdf"}}}}, Waiting: map[string]waitingNote{"a.pdf": {Identity: "old", Reason: "secret"}}}
	f := h.view(ScanState{}).Files[0]
	if f.Reason != "" || f.CanWait {
		t.Fatal(f)
	}
}
