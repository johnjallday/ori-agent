package fileparser

import (
	"context"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// These limits belong to an explicit Inbox read, not an inline preview,
// background indexing, or the smaller excerpts used in other reviews.
const (
	InboxFileBytes = 16 << 20
	InboxTextBytes = 384 << 10
	inboxPDFPages  = 256
	inboxPDFMode   = "--ori-private-inbox-pdf"
)

var inboxLimits = pdfLimits{inboxPDFMode, inboxPDFPages, InboxTextBytes, 5 * time.Second}

type InboxDocument struct {
	Text        string
	Pages       int
	Native      int
	OCR         []int // one-based original pages included in Text
	Missing     int
	Unprocessed int
	Omitted     int // readable pages outside the shared text budget
	Truncated   bool
	Problem     string
	included    []inboxPage
}

type inboxPage struct {
	start, content int
	ocr            bool
}

// Limit keeps the provider's shared text budget on a UTF-8 boundary.
func (d *InboxDocument) Limit(n int) {
	n = max(0, n)
	if len(d.Text) <= n {
		return
	}
	n = len(utf8Prefix(d.Text, n))
	// Never send a dangling page label or claim coverage beyond the cut.
	for len(d.included) > 0 {
		page := d.included[len(d.included)-1]
		if n > page.content {
			break
		}
		n = min(n, page.start)
		d.included = d.included[:len(d.included)-1]
		d.Omitted++
		if page.ocr {
			d.OCR = d.OCR[:len(d.OCR)-1]
		} else {
			d.Native--
		}
	}
	d.Text = strings.Clone(d.Text[:n]) // don't retain a multi-MiB source slice
	d.Truncated = true
}

// ReadInboxDocument receives only bytes from an already authorized handle.
// PDF decoding must never run in the HTTP process, even for a small file.
func ReadInboxDocument(ctx context.Context, name string, data []byte) InboxDocument {
	return ReadInboxDocumentWithProgress(ctx, name, data, nil)
}

// ReadInboxDocumentWithProgress reports only page numbers, never document data.
func ReadInboxDocumentWithProgress(ctx context.Context, name string, data []byte, scanning func(page, total int)) InboxDocument {
	if ctx.Err() != nil || len(data) > InboxFileBytes || !SupportsReviewFile(name) {
		return InboxDocument{}
	}
	if strings.EqualFold(filepath.Ext(name), ".pdf") {
		ctx, cancel := context.WithTimeout(ctx, inboxLimits.wall)
		defer cancel()
		return inboxPDFDocument(readPDFText(ctx, data, inboxLimits, scanning))
	}
	text, _, err := ExtractText(name, data)
	if err != nil || !utf8.ValidString(text) || strings.IndexByte(text, 0) >= 0 {
		return InboxDocument{}
	}
	doc := InboxDocument{Text: strings.TrimSpace(text)}
	doc.Limit(InboxTextBytes)
	return doc
}

func inboxPDFDocument(pages pdfPages) InboxDocument {
	doc := InboxDocument{Pages: pages.Total, Truncated: pages.Truncated, Problem: pages.Problem}
	doc.Unprocessed = pages.Total - len(pages.Text) + len(pages.unprocessed)
	var text strings.Builder
	for i, s := range pages.Text {
		page := i + 1
		if pages.unprocessed[page] {
			continue
		}
		s = strings.TrimSpace(s)
		if s == "" || strings.IndexByte(s, 0) >= 0 {
			doc.Missing++
			continue
		}
		start := text.Len()
		if start > 0 {
			text.WriteString("\n\n")
		}
		text.WriteString("[Page " + strconv.Itoa(page))
		if pages.recognized[page] {
			text.WriteString(" · OCR")
			doc.OCR = append(doc.OCR, page)
		} else {
			doc.Native++
		}
		text.WriteString("]\n")
		doc.included = append(doc.included, inboxPage{start, text.Len(), pages.recognized[page]})
		text.WriteString(s)
	}
	doc.Text = text.String()
	doc.Limit(InboxTextBytes)
	return doc
}
