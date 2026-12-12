package fileparser

import "testing"

// The Library's macOS Files integration runs the real limited child and
// rasterizer. The blank page must not shift the citation on the last page.
func TestLibraryPDFWorkerPreservesOriginalCitations(t *testing.T) {
	r := ReadLibraryFile(t.Context(), "signed.pdf", sevenPageAgreement())
	if r.Status != "partial" || r.Pages != 7 || len(r.Missing) != 1 || r.Missing[0] != 2 || len(r.Passages) != 6 || r.Passages[5].Page != 7 || r.Passages[5].Text != "Cancel in writing" {
		t.Fatalf("%+v", r)
	}
}
