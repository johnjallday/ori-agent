package awayreview

import (
	"errors"
	"reflect"
	"testing"
)

func taxScan() Definition {
	return Definition{Name: "2025 Tax Documents", Question: "Find tax invoices for 2025", Criteria: Criteria{Types: []string{"invoice"}, Dates: []string{"2025"}, DateMode: "tax"}, Folders: []string{"documents", "downloads"}}
}

func saveDefinition(t *testing.T, s *Service, d Definition) Definition {
	t.Helper()
	if _, err := s.Do(t.Context(), "me", Request{Action: "scan-save", Revision: s.revision, Definition: &d}); err != nil {
		t.Fatal(err)
	}
	v, err := s.Do(t.Context(), "me", Request{Action: "scan-options"})
	if err != nil || len(v.SavedScans) != 1 {
		t.Fatal(v, err)
	}
	return v.SavedScans[0]
}

func TestSavedScanIsPrivateAndStartsNothingAcrossRestart(t *testing.T) {
	s, _ := fixture(t)
	first := saveDefinition(t, s, taxScan())
	if first.ID == "" || first.Version == "" {
		t.Fatal(first)
	}
	other, err := s.Do(t.Context(), "other", Request{Action: "scan-options"})
	if err != nil || len(other.SavedScans) != 0 {
		t.Fatal(other, err)
	}
	next := New(s.db, s.resolve, s.host)
	defer next.Close()
	v, err := next.Do(t.Context(), "me", Request{Action: "scan-options"})
	if err != nil || !reflect.DeepEqual(v.SavedScans, []Definition{first}) || v.State != "" || next.worker != nil || s.worker != nil {
		t.Fatal(v, err)
	}
	edited := first
	edited.Criteria.DateMode = "issued"
	edited.Folders = []string{chosenKey}
	second := saveDefinition(t, next, edited)
	if second.Version == first.Version || second.ID != first.ID {
		t.Fatal(second)
	}
	for _, r := range []Request{{Action: "scan-delete", SavedScan: &first.ScanRef}, {Action: "scan-save", Definition: &first}} {
		r.Revision = s.revision // other process still has a locally current form
		if _, err := s.Do(t.Context(), "me", r); !errors.Is(err, ErrChanged) {
			t.Fatal(r, err)
		}
	}
	if _, err := next.Do(t.Context(), "me", Request{Action: "scan-delete", Revision: next.revision, SavedScan: &second.ScanRef}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Do(t.Context(), "me", Request{Action: "scan-save", Revision: s.revision, Definition: &second}); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	for _, table := range []string{"away_saved_scans", "away_sessions", "away_history", "away_scan_hits", "away_files"} {
		var n int
		if err := s.db.QueryRow(`SELECT count(*) FROM ` + table).Scan(&n); err != nil || n != 0 {
			t.Fatal(table, n, err)
		}
	}
}

func TestSavedStartRejectsStaleVersionAndUnintendedScope(t *testing.T) {
	s, _ := fixture(t)
	d := taxScan()
	d.Folders = []string{"desktop"}
	d = saveDefinition(t, s, d)
	sel := s.offer(t.Context(), "me", "documents").Selection
	r := Request{Action: "scan", Revision: s.revision, SavedScan: &d.ScanRef, Selected: []Selection{sel}}
	rejectScan(t, s, r)
	d.Folders = []string{"documents"}
	next := saveDefinition(t, s, d)
	r.Revision = s.revision
	rejectScan(t, s, r)
	r.SavedScan = &next.ScanRef
	r.Criteria = &next.Criteria
	rejectScan(t, s, r)
	r.Criteria = nil
	scanDo(t, s, Request{Action: "scan-delete", Revision: s.revision, SavedScan: &next.ScanRef})
	r.Revision = s.revision
	rejectScan(t, s, r)
	if s.worker != nil {
		t.Fatal("invalid confirmation started work")
	}
}

func TestSavedScanRefusesGrantsAndInvalidIntent(t *testing.T) {
	s, _ := fixture(t)
	for _, folders := range [][]string{nil, {"/tmp"}, {"documents", "documents"}, {chosenKey, "desktop"}} {
		d := taxScan()
		d.Folders = folders
		if _, err := s.Do(t.Context(), "me", Request{Action: "scan-save", Revision: s.revision, Definition: &d}); !errors.Is(err, ErrChanged) {
			t.Fatal(d, err)
		}
	}
	d := taxScan()
	for _, r := range []Request{{Action: "scan-save", Definition: &d, Selected: []Selection{{Key: "documents", Contents: true}}}, {Action: "scan-save", Definition: &d, Choice: &FolderChoice{Token: "old"}}, {Action: "scan", Definition: &d}, {Action: "summary", Definition: &d}} {
		r.Revision = s.revision
		if _, err := s.Do(t.Context(), "me", r); !errors.Is(err, ErrChanged) {
			t.Fatal(r, err)
		}
	}
}
