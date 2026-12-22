package awayreview

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func singleSaved(t *testing.T) (*Service, *Scope, Definition) {
	t.Helper()
	s, scope, dir := folderFixture(t)
	if err := os.WriteFile(filepath.Join(dir, "Paper.txt"), []byte("Invoice for tax year 2025."), 0600); err != nil {
		t.Fatal(err)
	}
	d := taxScan()
	d.Folders = []string{"documents"}
	return s, scope, saveDefinition(t, s, d)
}

func TestSavedResumeInvalidatesOtherWorker(t *testing.T) {
	s, _, d := singleSaved(t)
	v := scanDo(t, s, savedRequest(t, s, d, true))
	before, err := s.load(t.Context(), "me")
	if err != nil {
		t.Fatal(err)
	}
	other := New(s.db, s.resolve, s.host)
	other.idle, other.resources = s.idle, s.resources
	defer other.Close()
	scanDo(t, other, Request{Action: "scan-resume", Review: v.Review, Revision: other.revision})
	scanDo(t, other, Request{Action: "scan-pause", Review: v.Review, Revision: other.revision})
	if err := s.reviewFiles(t.Context(), "me", before); !errors.Is(err, ErrChanged) {
		t.Fatal("superseded reader still admitted", err)
	}
	if err := s.transition(t.Context(), "me", &before); !errors.Is(err, ErrChanged) {
		t.Fatal("old session still owns CAS", err)
	}
	if library := scanDo(t, other, Request{Action: "scan-library"}); len(library.SavedScans) != 1 || len(library.Folders) != 0 {
		t.Fatal(library)
	}
}

func TestSavedForgetDuringPauseDoesNotBecomeNew(t *testing.T) {
	s, scope, d := singleSaved(t)
	finishSaved(t, s, savedRequest(t, s, d, true))
	ack := scanDo(t, s, savedRequest(t, s, d, true))
	scanDo(t, s, Request{Action: "scan-pause", Review: ack.Review, Revision: s.revision})
	q := FileRequest{Key: "documents", Workspace: scope.Workspace}
	change(t, s, fileNamed(t, s, q, "Paper.txt"), FileEdit{Action: "forget"})
	v := finishSaved(t, s, Request{Action: "scan-resume", Review: ack.Review, Revision: s.revision})
	if !v.Matches.Comparison.Incomplete || len(v.Matches.Items) != 1 || v.Matches.Items[0].Change != "" {
		t.Fatal(v.Matches)
	}
}

func TestSavedInventoryAloneCannotRestoreDeeperEvidence(t *testing.T) {
	s, _, d := singleSaved(t)
	first := finishSaved(t, s, savedRequest(t, s, d, true))
	finishSaved(t, s, savedRequest(t, s, d, false))
	ack := scanDo(t, s, savedRequest(t, s, d, true))
	s.worker.stop()
	run, err := s.load(t.Context(), "me")
	if err != nil {
		t.Fatal(err)
	}
	if ok, err := s.inventory(t.Context(), "me", run, run.Selected[0]); err != nil || !ok {
		t.Fatal(ok, err)
	}
	scanDo(t, s, Request{Action: "scan-stop", Review: ack.Review, Revision: s.revision})
	old := scanDo(t, s, Request{Action: "scan-report", Review: first.Review})
	if len(old.Matches.Items) != 0 || !old.Matches.Limited {
		t.Fatal(old.Matches)
	}
}

func TestSavedNewPathDespiteUnsupportedNeighbor(t *testing.T) {
	s, scope, d := singleSaved(t)
	if err := os.WriteFile(filepath.Join(scope.Root.Path, "unknown.zip"), []byte("unsupported"), 0600); err != nil {
		t.Fatal(err)
	}
	first := finishSaved(t, s, savedRequest(t, s, d, true))
	if first.Folders[0].Progress.Unsupported != 1 {
		t.Fatal(first.Folders)
	}
	if err := os.WriteFile(filepath.Join(scope.Root.Path, "Added.txt"), []byte("Invoice for tax year 2025."), 0600); err != nil {
		t.Fatal(err)
	}
	second := finishSaved(t, s, savedRequest(t, s, d, true))
	for _, item := range second.Matches.Items {
		if item.Name == "Added.txt" && item.Change == "new" && second.Matches.Comparison.Incomplete {
			return
		}
	}
	t.Fatal(second.Matches)
}

func TestSavedAwayInterruptedCountsSurviveRevocation(t *testing.T) {
	s, scope, d := singleSaved(t)
	r := savedRequest(t, s, d, true)
	r.Action = "activate"
	scanDo(t, s, r)
	s.worker.stop()
	run, err := s.load(t.Context(), "me")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.reviewFiles(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	scope.Instance = "replaced"
	if err := s.skip(t.Context(), "me", run, run.Selected[0]); err != nil {
		t.Fatal(err)
	}
	endReview(t, s)
	v := scanDo(t, s, Request{Action: "scan-report", Review: run.ID})
	if p := v.Folders[0].Progress; p == nil || p.Total != 1 || p.Remaining != 0 || len(v.Matches.Items) != 0 || !v.Matches.Comparison.Incomplete {
		t.Fatal(v.Folders, v.Matches)
	}
}
