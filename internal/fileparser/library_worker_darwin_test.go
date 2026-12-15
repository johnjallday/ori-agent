package fileparser

import "testing"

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

// The Library's macOS Files integration runs the real limited child and
// rasterizer. The blank page must not shift the citation on the last page.
func TestLibraryPDFWorkerPreservesOriginalCitations(t *testing.T) {
	r := ReadLibraryFile(t.Context(), "signed.pdf", sevenPageAgreement())
	if r.Status != "partial" || r.Pages != 7 || len(r.Missing) != 1 || r.Missing[0] != 2 || len(r.Passages) != 6 || r.Passages[5].Page != 7 || r.Passages[5].Text != "Cancel in writing" {
		t.Fatalf("%+v", r)
	}
}
