//go:build !darwin || !cgo

package fileparser

import (
	"bytes"
	"strings"
	"unicode/utf8"

	"github.com/ledongthuc/pdf"
)

const nativePDF = false

func withinPDFMemory() bool { return true }

func recognizePDFPage([]byte, int) ocrResult { return ocrResult{Problem: OCRUnavailable} }

// Only for builds without PDFKit. Never retry a protection decision or
// parser failure with a less strict decoder.
func openPDFPages(data []byte, limits pdfLimits) pdfPages {
	r, err := pdf.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return pdfPages{Problem: PDFUnreadable}
	}
	return collectPDFPages(r.NumPage(), limits, func(page int) (text string) {
		defer func() {
			if recover() != nil {
				text = ""
			}
		}()
		p := r.Page(page)
		if p.V.IsNull() {
			return ""
		}
		text, err := p.GetPlainText(nil)
		if err != nil || !utf8.ValidString(text) || strings.ContainsRune(text, 0) {
			return ""
		}
		return strings.TrimSpace(text)
	})
}
