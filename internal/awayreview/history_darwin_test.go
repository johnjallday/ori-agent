package awayreview

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func historyView(t *testing.T, s *Service, review string) View {
	t.Helper()
	v, err := s.Do(t.Context(), "me", Request{Action: "history", Review: review})
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func endReview(t *testing.T, s *Service) {
	t.Helper()
	if _, err := s.Do(t.Context(), "me", Request{Action: "dismiss", Revision: s.revision}); err != nil {
		t.Fatal(err)
	}
}

func TestHistoryCountsSurviveReplacementRestartAndForget(t *testing.T) {
	s, scope, q := reviewFixture(t, map[string]string{"Bill.txt": "Due 2031-05-06", "Plan.txt": "Secret plan"})
	old := fileNamed(t, s, q, "Bill.txt")
	if _, err := s.db.Exec(`INSERT INTO away_ai VALUES('me','run','stamp',1,21,'Travel')`); err != nil {
		t.Fatal(err)
	}
	endReview(t, s)
	var count int
	if err := s.db.QueryRow(`SELECT count(*) FROM away_ai`).Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
	if err := os.WriteFile(filepath.Join(scope.Root.Path, "Bill.txt"), []byte("Due 2032-06-07"), 0600); err != nil {
		t.Fatal(err)
	}
	reviewAgain(t, s, scope, "second", true)
	endReview(t, s)
	next := New(s.db, s.resolve, s.host)
	defer next.Close()
	v := historyView(t, next, "")
	if v.Review != "second" || len(v.History) != 2 || v.History[1].Started == "" || v.History[1].Ended == "" || v.History[1].Outcome != "complete" || v.Folders[0].Progress.Reused != 1 {
		t.Fatal(v)
	}
	refused(t, next, "me", old)
	first := historyView(t, next, "run").Folders[0]
	if first.Progress.Total != 2 || first.Progress.Reused != 0 || len(first.Findings) != 1 || first.Findings[0].Path != "Plan.txt" {
		t.Fatal(first)
	}
	change(t, next, fileNamed(t, next, q, "Plan.txt"), FileEdit{Action: "forget"})
	if f := historyView(t, next, "run").Folders[0]; f.Progress.Total != 2 || len(f.Findings) != 0 {
		t.Fatal(f)
	}
	if _, err := next.Do(t.Context(), "another", Request{Action: "history", Review: "run"}); !errors.Is(err, ErrChanged) {
		t.Fatal("other owner", err)
	}
	if err := next.forget(t.Context(), "me"); err != nil {
		t.Fatal(err)
	}
	if err := s.db.QueryRow(`SELECT (SELECT count(*) FROM away_seen)+(SELECT count(*) FROM away_history)`).Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
}

func TestEndedShallowReviewCannotRestoreText(t *testing.T) {
	s, scope, q := reviewFixture(t, map[string]string{"Bill.txt": "Due 2031-05-06"})
	old := fileNamed(t, s, q, "Bill.txt")
	endReview(t, s)
	reviewAgain(t, s, scope, "metadata", false)
	endReview(t, s)
	refused(t, s, "me", old)
	for _, r := range []Request{{Action: "history", Review: "run"}, {Action: "records", Revision: s.revision}, {Action: "file", File: &q}, {Action: "summary"}} {
		v, err := s.Do(t.Context(), "me", r)
		data, _ := json.Marshal(v)
		// The whole date, not the year: a response carries random hex (revision,
		// proof, stamp), and now and then that spells "2031".
		if err != nil || strings.Contains(string(data), "2031-05-06") || (r.Action == "summary" && (!v.Saved || len(v.History) != 0 || len(v.Folders) != 0)) {
			t.Fatal(string(data), err)
		}
	}
	scope.Instance = "replacement"
	if f := historyView(t, s, "metadata").Folders[0]; f.Problem != revoked || len(f.Findings) != 0 || f.Manager != "" {
		t.Fatal(f)
	}
}

func TestInterruptedEndAfterPauseAndResume(t *testing.T) {
	s, _ := fixture(t)
	v, err := s.Do(t.Context(), "me", Request{Action: "view"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Do(t.Context(), "me", Request{Action: "activate", Revision: v.Revision, Selected: []Selection{v.Folders[0].Selection}}); err != nil {
		t.Fatal(err)
	}
	before := historyView(t, s, "").History[0]
	for _, action := range []string{"pause", "resume", "pause"} {
		if _, err := s.Do(t.Context(), "me", Request{Action: action, Revision: s.revision}); err != nil {
			t.Fatal(err)
		}
	}
	endReview(t, s)
	after := historyView(t, s, "").History
	if len(after) != 1 || after[0].ID != before.ID || after[0].Started != before.Started || after[0].Ended == "" || after[0].Outcome != "interrupted" {
		t.Fatal(before, after)
	}
}
