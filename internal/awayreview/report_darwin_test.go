package awayreview

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestReportFiltersReplacedFilesAndRevokedManager(t *testing.T) {
	s, scope, docs := folderFixture(t)
	for _, name := range []string{"Plan.txt", "Plan draft.txt", "Plan final.txt"} {
		if err := os.WriteFile(filepath.Join(docs, name), []byte("Due 2030-03-01"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	sel := Selection{Key: "documents", Proof: scope.proof("me", "documents"), Contents: true}
	run := session{ID: "run", State: "complete", Selected: []Selection{sel}}
	if err := s.reviewFiles(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	if err := s.save(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	read := func(action string) string {
		t.Helper()
		v, err := s.Do(t.Context(), "me", Request{Action: action})
		if err != nil {
			t.Fatal(err)
		}
		data, _ := json.Marshal(v)
		return string(data)
	}
	if summary := read("summary"); strings.Contains(summary, "Plan") || strings.Contains(summary, "River") || !strings.Contains(summary, "complete") {
		t.Fatal(summary)
	}
	if report := read("view"); !strings.Contains(report, "Due 2030-03-01") || !strings.Contains(report, `"related"`) || strings.Contains(report, docs) || strings.Contains(report, "Witness") {
		t.Fatal(report)
	}
	// Stand in for two unhydrated iCloud items, not rows we may open.
	if _, err := s.db.Exec(`UPDATE away_coverage SET unavailable=2 WHERE run='run'`); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(docs, "Plan.txt")); err != nil {
		t.Fatal(err)
	}
	if report := read("view"); strings.Contains(report, "Plan.txt") || strings.Count(report, `"related"`) != 2 || !strings.Contains(report, `"unavailable":2`) || !strings.Contains(report, `"stale":1`) || !strings.Contains(report, "skipped") {
		t.Fatal(report)
	}
	scope.Manager = "new lead"
	// The whole date, not the year: the report's random hex can spell "2030".
	if report := read("view"); strings.Contains(report, "Plan") || strings.Contains(report, "2030-03-01") || strings.Contains(report, "new lead") || strings.Contains(report, "River") || !strings.Contains(report, "Skipped") {
		t.Fatal(report)
	}
}

func TestReportBoundedAndInspectableAfterDismiss(t *testing.T) {
	s, scope, docs := folderFixture(t)
	for i := range 10 {
		if err := os.WriteFile(filepath.Join(docs, fmt.Sprintf("paper%d.md", i)), []byte("draft"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	run := session{ID: "run", State: "complete", Selected: []Selection{{Key: "documents", Proof: scope.proof("me", "documents")}}}
	if err := s.reviewFiles(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	if err := s.save(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	v, err := s.Do(t.Context(), "me", Request{Action: "view"})
	if err != nil || len(v.Folders[0].Findings) != 8 || v.Folders[0].Next != 8 {
		t.Fatal(v, err)
	}
	v, err = s.Do(t.Context(), "me", Request{Action: "dismiss", Revision: v.Revision})
	if err != nil || v.State != "" || len(v.Folders[0].Findings) != 0 || !v.Saved {
		t.Fatal(v, err)
	}
	v, err = s.Do(t.Context(), "me", Request{Action: "records", Revision: v.Revision, Offsets: map[string]int{"documents": 8}})
	if err != nil || len(v.Folders[0].Findings) != 2 {
		t.Fatal(v, err)
	}
	v, err = s.Do(t.Context(), "me", Request{Action: "forget", Revision: v.Revision})
	if err != nil || v.Saved {
		t.Fatal(v, err)
	}
}
