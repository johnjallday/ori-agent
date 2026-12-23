package awayreview

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPartialRetryPreservesEarlierComparison(t *testing.T) {
	s, scope, _ := managerReview(t, "downloads", map[string]string{"Sample.md": "draft", "Sample v2.md": strings.Repeat("text ", 40000)})
	endReview(t, s)
	sel := Selection{Key: "downloads", Proof: scope.proof("me", "downloads"), Contents: true}
	for _, id := range []string{"deep", "retry"} {
		run := session{ID: id, Selected: []Selection{sel}, State: "waiting"}
		if err := s.save(t.Context(), "me", run); err != nil {
			t.Fatal(err)
		}
		if ok, err := s.inventory(t.Context(), "me", session{ID: id}, sel); !ok || err != nil {
			t.Fatal(err)
		}
		if id == "retry" {
			old := historyView(t, s, "deep")
			v := historyView(t, s, "")
			if old.Pending != 1 || len(old.Folders[0].Findings) != 2 || v.Pending != 1 || v.Folders[0].Progress.Remaining != 1 {
				t.Fatal(old, v)
			}
		}
		if err := s.reviewFiles(t.Context(), "me", run); err != nil {
			t.Fatal(err)
		}
		run.State = "complete"
		if err := s.save(t.Context(), "me", run); err != nil {
			t.Fatal(err)
		}
		endReview(t, s)
	}
	if old := historyView(t, s, "deep"); old.Pending != 1 || old.Folders[0].Progress.Partial != 1 || old.Folders[0].Progress.New != 0 {
		t.Fatal(old)
	}
}

func TestExplicitComparisonPrecedesMatchLimitAndExplanation(t *testing.T) {
	files := map[string]string{}
	for i := 1; i <= 7; i++ {
		files[fmt.Sprintf("Guide v%d.pdf", i)] = "synthetic"
	}
	s, _, q := managerReview(t, "downloads", files)
	q.Ref = fileNamed(t, s, q, "Guide v1.pdf").Ref
	peers := inspectFile(t, s, q)[0].Matches
	if len(peers) != 4 {
		t.Fatal(peers)
	}
	for name := range files {
		if name == "Guide v1.pdf" {
			continue
		}
		q.Peer = fileNamed(t, s, FileRequest{Key: q.Key, Workspace: q.Workspace}, name).Ref
		d := inspectFile(t, s, q)[0]
		if len(d.Matches) != 1 || d.Matches[0].Path != name || d.Related != name || len(d.Decisions) != 1 || !strings.Contains(strings.Join(d.Advice.Reasons, " "), name) {
			t.Fatal(name, d)
		}
	}
}

func TestOtherDepthDoesNotRepeatChangeAndSkippedIsNotNew(t *testing.T) {
	s, scope, _ := reviewFixture(t, map[string]string{"Guide.txt": "first"})
	endReview(t, s)
	reviewAgain(t, s, scope, "shallow", false)
	if p := historyView(t, s, "").Folders[0].Progress; p.New+p.Changed != 0 {
		t.Fatal(p)
	}
	endReview(t, s)
	if err := os.WriteFile(filepath.Join(scope.Root.Path, "Guide.txt"), []byte("second"), 0600); err != nil {
		t.Fatal(err)
	}
	reviewAgain(t, s, scope, "changed", false)
	endReview(t, s)
	reviewAgain(t, s, scope, "deep", true)
	if p := historyView(t, s, "").Folders[0].Progress; p.New+p.Changed != 0 {
		t.Fatal(p)
	}
	endReview(t, s)
	if err := os.WriteFile(filepath.Join(scope.Root.Path, "New.txt"), []byte("temporary"), 0600); err != nil {
		t.Fatal(err)
	}
	sel := Selection{Key: "documents", Proof: scope.proof("me", "documents"), Contents: true}
	if ok, err := s.inventory(t.Context(), "me", session{ID: "skip"}, sel); !ok || err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(scope.Root.Path, "New.txt")); err != nil {
		t.Fatal(err)
	}
	reviewAgain(t, s, scope, "skip", true)
	endReview(t, s)
	if p := historyView(t, s, "skip").Folders[0].Progress; p.Skipped != 1 || p.New+p.Changed != 0 || p.Partial+p.Unreadable != 0 {
		t.Fatal(p)
	}
}

func TestPreHistoryRecordsRemainReachable(t *testing.T) {
	s, _, _ := reviewFixture(t, map[string]string{"Gift.txt": "old"})
	endReview(t, s)
	if _, err := s.db.Exec(`DELETE FROM away_history`); err != nil {
		t.Fatal(err)
	}
	v, err := s.Do(t.Context(), "me", Request{Action: "summary"})
	if err != nil || !v.Saved || len(v.Folders) > 0 {
		t.Fatal(v, err)
	}
	v, err = s.Do(t.Context(), "me", Request{Action: "report"})
	if err != nil || !v.Records || len(v.Folders[0].Findings) != 1 || v.Folders[0].Findings[0].Path != "Gift.txt" {
		t.Fatal(v, err)
	}
}

func TestEndDoesNotWaitForReportAndInvalidatesLateProjection(t *testing.T) {
	s, _, _ := managerReview(t, "desktop", map[string]string{"Poster export.png": "one"})
	entered, release := make(chan struct{}), make(chan struct{})
	s.host.Desktop = func(context.Context, string, Scope) func(string) Choices {
		close(entered)
		<-release
		return func(string) Choices { return Choices{Pinned: true} }
	}
	ctx := t.Context()
	result := make(chan error, 1)
	go func() { _, err := s.Do(ctx, "me", Request{Action: "history"}); result <- err }()
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		close(release)
		t.Fatal("report did not start")
	}
	ended := make(chan error, 1)
	go func() { _, err := s.Do(ctx, "me", Request{Action: "dismiss", Revision: s.revision}); ended <- err }()
	select {
	case err := <-ended:
		close(release)
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		close(release)
		t.Fatal("command blocked by report")
	}
	if err := <-result; !errors.Is(err, ErrChanged) {
		t.Fatal("late report", err)
	}
}
