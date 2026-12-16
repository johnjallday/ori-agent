package fileparser

import (
	"slices"
	"testing"
)

func TestLibraryPDFWorkerKeepsItsOwnPageBudget(t *testing.T) {
	lines := make([]string, 120)
	for i := range lines {
		lines[i] = "Ordinary page"
	}
	lines[63] = "Last page within scope"
	lines[64] = "Outside the library budget"
	r := ReadLibraryFile(t.Context(), "long.pdf", libraryPDFSample(lines...))
	if r.Status != "partial" || r.Pages != 120 || r.Unprocessed != 56 || len(r.Passages) != 64 || r.Passages[63].Page != 64 || r.Passages[63].OCR || r.Passages[63].Text != lines[63] {
		t.Fatalf("library page boundary: %+v", r)
	}
}

// The real OCR worker may finish blank or exhaust its budget. Either way
// page 2 must be counted exactly once and every native citation preserved.
func TestLibraryPDFWorkerPreservesOriginalCitations(t *testing.T) {
	r := ReadLibraryFile(t.Context(), "signed.pdf", sevenPageAgreement())
	blank := slices.Equal(r.Missing, []int{2}) && r.Unprocessed == 0
	unprocessed := len(r.Missing) == 0 && r.Unprocessed == 1
	if r.Status != "partial" || r.Pages != 7 || (!blank && !unprocessed) {
		t.Fatalf("page accounting: %+v", r)
	}
	want := []Passage{
		{1, 1, false, "Signed contract"}, {2, 3, false, "3"},
		{3, 4, false, "4"}, {4, 5, false, "5"},
		{5, 6, false, "6"}, {6, 7, false, "Cancel in writing"},
	}
	if !slices.Equal(r.Passages, want) {
		t.Fatalf("citations: got %+v, want %+v", r.Passages, want)
	}
}
