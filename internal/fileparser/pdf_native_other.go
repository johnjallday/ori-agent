//go:build !darwin || !cgo

package fileparser

import (
	"bytes"

	"github.com/ledongthuc/pdf"
)

func withinPDFMemory() bool { return true }

func recognizePDFPage([]byte, int) ocrResult { return ocrResult{Problem: OCRUnavailable} }

// Only for builds without PDFKit. Never retry a protection decision or
// parser failure with a less strict decoder.
func openPDFPages(data []byte, limits pdfLimits) pdfPages {
	r, err := pdf.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return pdfPages{Problem: PDFUnreadable}
	}
	return collectPDFPages(r.NumPage(), limits, func(page int) string {
		return libraryPageText(r, page)
	})
}
