package fileparser

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"strconv"
	"time"
)

const (
	pdfScanLimit   = 8
	ocrPageBytes   = 64 << 10
	OCRUnavailable = "local OCR unavailable"
)

// Do not multiply the Vision working set across simultaneous chats and scans.
var scanSlot = make(chan struct{}, 1)

type ocrResult struct {
	Text      string
	Problem   string
	Truncated bool
}

func extractPDFScan(data []byte, mode string, page int, out io.Writer) int {
	result := recognizePDFPage(data, page)
	// Preserve Library's optional English-only path on older Macs. Never
	// fall back on a protected, failed or timed-out read, or for Inbox.
	if result.Problem == OCRUnavailable && mode == libraryPDFMode {
		if png := renderLibraryPage(data, page); len(png) > 0 {
			if _, err := out.Write(png); err != nil {
				return 2
			}
			return 0
		}
	}
	if json.NewEncoder(out).Encode(result) != nil {
		return 2
	}
	return 0
}

// A page that exhausts a native worker's CPU/memory budget must not discard
// text from the first pass or other completed pages. Vision returns only text.
func readScan(ctx context.Context, data []byte, mode string, page int) ocrResult {
	select {
	case scanSlot <- struct{}{}:
		defer func() { <-scanSlot }()
	case <-ctx.Done():
		return ocrResult{Problem: PDFTimeout}
	}
	raw, problem := runPDFWorker(ctx, data, 3*time.Second, mode, strconv.Itoa(page))
	if problem != "" {
		return ocrResult{Problem: problem}
	}
	if mode == libraryPDFMode && bytes.HasPrefix(raw, []byte("\x89PNG\r\n\x1a\n")) {
		return ocrResult{Text: recognize(ctx, raw)}
	}
	var result ocrResult
	if json.Unmarshal(raw, &result) != nil || len(result.Text) > ocrPageBytes {
		return ocrResult{Problem: PDFUnreadable}
	}
	return result
}

func (p *pdfPages) fillScans(ctx context.Context, budget int, read func(int) ocrResult) {
	// Reserve all ordinary text before adding a single byte of OCR.
	for _, text := range p.Text {
		budget -= len(text)
	}
	p.recognized = make(map[int]bool)
	p.unprocessed = make(map[int]bool)
	attempts := 0
	for i, text := range p.Text {
		if text != "" {
			continue
		}
		page := i + 1
		if ctx.Err() != nil {
			p.Problem = PDFTimeout
		}
		if attempts >= pdfScanLimit || budget <= 0 || p.Problem == PDFTimeout || p.Problem == OCRUnavailable {
			p.unprocessed[page] = true
			continue
		}
		attempts++
		result := read(page)
		if result.Problem != "" {
			p.Problem = result.Problem
			p.unprocessed[page] = true
			continue
		}
		if result.Truncated || len(result.Text) > budget {
			p.Truncated = true
		}
		if s := utf8Prefix(result.Text, budget); s != "" {
			p.Text[i] = s
			p.recognized[page] = true
			budget -= len(s)
		}
	}
}
