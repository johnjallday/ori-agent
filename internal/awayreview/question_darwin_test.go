package awayreview

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func questionFixture(t *testing.T) (*Service, *Scope, string) {
	t.Helper()
	s, scope, dir := folderFixture(t)
	for name, text := range map[string]string{
		"paper.txt":            "Invoice for travel. " + strings.Repeat("line item ", 150) + "Deductible for tax year 2025. AC-413.",
		"2025-tax-invoice.txt": "Shopping list",
		"locked.pdf":           "not a PDF",
		"other.zip":            "unknown",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return s, scope, dir
}

func runQuestion(t *testing.T, s *Service, id string, criteria *Criteria, read bool) session {
	t.Helper()
	sel := s.offer(t.Context(), "me", "documents").Selection
	sel.Contents = read
	run := session{ID: scanPrefix + id, State: "waiting", Selected: []Selection{sel}, Criteria: criteria}
	if err := s.save(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	run, err := s.load(t.Context(), "me")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.reviewFiles(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	run.State = "complete"
	if err := s.transition(t.Context(), "me", &run); err != nil {
		t.Fatal(err)
	}
	return run
}

func TestQuestionRechecksFinishedFilesButNeverExceedsDepth(t *testing.T) {
	s, _, _ := questionFixture(t)
	runQuestion(t, s, "ordinary", nil, true)
	run := runQuestion(t, s, "tax", taxQuestion(), true)
	var raw string
	if err := s.db.QueryRow(`SELECT evidence FROM away_scan_hits WHERE run=? AND path='paper.txt'`, run.ID).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var hit scanEvidence
	if err := json.Unmarshal([]byte(raw), &hit); err != nil || len(hit.Quotes) != 2 || hit.Quotes[1].Number < 2 || !strings.Contains(hit.Quotes[1].Text, "2025") {
		t.Fatal(hit, err)
	}
	for _, tc := range []struct {
		id   string
		q    *Criteria
		read bool
		want int
	}{
		{"id", &Criteria{Identifiers: []string{"AC-413"}}, true, 1},
		{"metadata", taxQuestion(), false, 1},
		{"other", &Criteria{Identifiers: []string{"AC-413"}}, false, 0},
	} {
		run := runQuestion(t, s, tc.id, tc.q, tc.read)
		var count int
		if err := s.db.QueryRow(`SELECT count(*) FROM away_scan_hits WHERE run=?`, run.ID).Scan(&count); err != nil || count != tc.want {
			t.Fatal(tc.id, count, err)
		}
	}
}
