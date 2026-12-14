package fileparser

import (
	"context"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestPDFScanOnlyFillsGapsInPageOrder(t *testing.T) {
	pages := pdfPages{Total: 6, Text: []string{"끝", "", "", "", "", "Final scene"}}
	var attempts []int
	pages.fillScans(t.Context(), 1000, func(page int) ocrResult {
		attempts = append(attempts, page)
		switch page {
		case 2:
			return ocrResult{Text: "파란 우산"}
		case 3:
			return ocrResult{} // blank
		default:
			return ocrResult{Problem: PDFTimeout}
		}
	})
	doc := inboxPDFDocument(pages)
	if !slices.Equal(attempts, []int{2, 3, 4}) || doc.Native != 2 || !slices.Equal(doc.OCR, []int{2}) || doc.Missing != 1 || doc.Unprocessed != 2 || doc.Problem != PDFTimeout {
		t.Fatalf("attempts %v, receipt %+v", attempts, doc)
	}
	if doc.Text != "[Page 1]\n끝\n\n[Page 2 · OCR]\n파란 우산\n\n[Page 6]\nFinal scene" {
		t.Fatal(doc.Text)
	}
	doc.Limit(strings.Index(doc.Text, "파란") + 1)
	if doc.Text != "[Page 1]\n끝" || !doc.Truncated || len(doc.OCR) != 0 || doc.Native != 1 || doc.Omitted != 2 {
		t.Fatalf("claimed to share omitted pages: %+v", doc)
	}
}

func TestPDFScanBoundsAndCancellation(t *testing.T) {
	for _, stop := range []int{1, pdfScanLimit} {
		ctx, cancel := context.WithCancel(t.Context())
		pages := pdfPages{Total: 120, Text: make([]string, 100)}
		pages.Text[99] = "Ending"
		count := 0
		pages.fillScans(ctx, 1000, func(int) ocrResult {
			count++
			if stop == 1 {
				cancel()
			}
			return ocrResult{Text: "장면"}
		})
		cancel()
		doc := inboxPDFDocument(pages)
		if count != stop || len(doc.OCR) != stop || doc.Unprocessed != 119-stop || !strings.HasSuffix(doc.Text, "Ending") {
			t.Fatalf("attempts=%d, receipt %+v", count, doc)
		}
	}
}

func TestPDFScanReservesNativeText(t *testing.T) {
	pages := pdfPages{Total: 2, Text: []string{"", "End"}}
	pages.fillScans(t.Context(), 7, func(int) ocrResult { return ocrResult{Text: "장면"} })
	if !pages.Truncated || !utf8.ValidString(pages.Text[0]) || !slices.Equal(pages.Text, []string{"장", "End"}) {
		t.Fatalf("unexpected budget: %+v", pages)
	}
}

func TestPDFWorkerRejectsOutOfScopePage(t *testing.T) {
	for _, args := range [][]string{{inboxPDFMode, "257"}, {libraryPDFMode, "65"}, {inboxPDFMode, "-1"}, {libraryPDFMode, "file.pdf"}} {
		if handled, code := RunReviewPDFWorker(args); !handled || code == 0 {
			t.Fatalf("worker accepted %v", args)
		}
	}
}
