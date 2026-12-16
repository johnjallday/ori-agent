package fileparser

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"slices"
	"strings"
	"testing"
)

func TestMain(m *testing.M) {
	if handled, code := RunReviewPDFWorker(os.Args[1:]); handled {
		os.Exit(code)
	}
	os.Exit(m.Run())
}

func libraryPDFSample(lines ...string) []byte {
	objects := []string{"<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"}
	var kids []string
	for _, line := range lines {
		kids = append(kids, fmt.Sprintf("%d 0 R", len(objects)+1))
		content := "BT /F1 12 Tf 40 730 Td (" + line + ") Tj ET"
		objects = append(objects, fmt.Sprintf("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents %d 0 R >>", len(objects)+2), fmt.Sprintf("<< /Length %d >>\nstream\n%s\nendstream", len(content), content))
	}
	objects[1] = fmt.Sprintf("<< /Type /Pages /Kids [%s] /Count %d >>", strings.Join(kids, " "), len(kids))
	var b bytes.Buffer
	b.WriteString("%PDF-1.4\n")
	var offsets []int
	for i, obj := range objects {
		offsets = append(offsets, b.Len())
		fmt.Fprintf(&b, "%d 0 obj\n%s\nendobj\n", i+1, obj)
	}
	start := b.Len()
	fmt.Fprintf(&b, "xref\n0 %d\n0000000000 65535 f \n", len(objects)+1)
	for _, off := range offsets {
		fmt.Fprintf(&b, "%010d 00000 n \n", off)
	}
	fmt.Fprintf(&b, "trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(objects)+1, start)
	return b.Bytes()
}

func sevenPageAgreement() []byte {
	return libraryPDFSample("Signed contract", "", "3", "4", "5", "6", "Cancel in writing")
}

func TestLibraryReferencesOriginalPageIncludingEmptyPages(t *testing.T) {
	// Exercise the parser on a synthetic document independent of the host's
	// child process limits. A race-instrumented Linux binary can exceed the
	// worker's address-space budget before parsing its first page.
	var out bytes.Buffer
	if code := extractPDFPages(sevenPageAgreement(), libraryLimits, &out); code != 0 {
		t.Fatalf("PDF extraction exited with %d", code)
	}
	var pages pdfPages
	if err := json.Unmarshal(out.Bytes(), &pages); err != nil {
		t.Fatal(err)
	}
	if pages.Total != 7 || len(pages.Text) != 7 || strings.TrimSpace(pages.Text[1]) != "" || strings.TrimSpace(pages.Text[6]) != "Cancel in writing" {
		t.Fatalf("pages: %+v", pages)
	}
}

func TestLibraryPDFScanDistinguishesBlankPageFromTimeout(t *testing.T) {
	for _, tc := range []struct {
		name            string
		result          ocrResult
		wantUnprocessed map[int]bool
	}{
		{name: "blank"},
		{name: "timeout", result: ocrResult{Problem: PDFTimeout}, wantUnprocessed: map[int]bool{2: true}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pages := openPDFPages(sevenPageAgreement(), libraryLimits)
			text := slices.Clone(pages.Text)
			var scanned []int
			pages.fillScans(t.Context(), libraryLimits.text, func(page int) ocrResult {
				scanned = append(scanned, page)
				return tc.result
			})

			if !slices.Equal(scanned, []int{2}) || pages.Problem != tc.result.Problem {
				t.Fatalf("scanned %v, problem %q", scanned, pages.Problem)
			}
			if !maps.Equal(pages.unprocessed, tc.wantUnprocessed) {
				t.Fatalf("unprocessed pages: got %v, want %v", pages.unprocessed, tc.wantUnprocessed)
			}
			if len(pages.recognized) != 0 || !slices.Equal(pages.Text, text) {
				t.Fatalf("unexpected OCR or shifted text: %+v", pages)
			}
		})
	}
}

func TestLibrarySeparatesUnsupportedUnreadableAndLimitedText(t *testing.T) {
	for _, tc := range []struct{ name, data, want string }{
		{"unknown.html", "hello", "unsupported"}, {"bad.png", "some/path", "unreadable"}, {"malformed.pdf", "foo", "unreadable"}, {"empty.txt", "", "unreadable"}, {"invalid.md", "x\x00y", "unreadable"}, {"letter.md", "Hello", "readable"}, {"huge.txt", strings.Repeat("界", libraryTextBytes), "partial"},
	} {
		r := ReadLibraryFile(t.Context(), tc.name, []byte(tc.data))
		if r.Status != tc.want {
			t.Errorf("%s: %s", tc.name, r.Status)
		}
		for i, p := range r.Passages {
			if p.Number != i+1 || p.Page != 0 || p.Text == "" {
				t.Fatal("passage", i)
			}
		}
	}
}
