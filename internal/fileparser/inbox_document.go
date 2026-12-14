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
	inboxPDFPage   = -2 // private worker dispatch, never a user page number
)

var inboxLimits = pdfLimits{inboxPDFMode, inboxPDFPages, InboxTextBytes, 5 * time.Second}

type InboxDocument struct {
	Text      string
	Pages     int
	Missing   int
	Truncated bool
	Problem   string
}

// Limit keeps the provider's shared text budget on a UTF-8 boundary.
func (d *InboxDocument) Limit(n int) {
	n = max(0, n)
	if len(d.Text) <= n {
		return
	}
	d.Text = strings.Clone(utf8Prefix(d.Text, n)) // don't retain a multi-MiB source slice
	d.Truncated = true
}

// ReadInboxDocument receives only bytes from an already authorized handle.
// PDF decoding must never run in the HTTP process, even for a small file.
func ReadInboxDocument(ctx context.Context, name string, data []byte) InboxDocument {
	if ctx.Err() != nil || len(data) > InboxFileBytes || !SupportsReviewFile(name) {
		return InboxDocument{}
	}
	if strings.EqualFold(filepath.Ext(name), ".pdf") {
		return inboxPDFDocument(readPDFText(ctx, data, inboxLimits))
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
	var text strings.Builder
	for i, s := range pages.Text {
		s = strings.TrimSpace(s)
		if s == "" || strings.IndexByte(s, 0) >= 0 {
			doc.Missing++
			continue
		}
		if text.Len() > 0 {
			text.WriteString("\n\n")
		}
		text.WriteString("[Page " + strconv.Itoa(i+1) + "]\n")
		text.WriteString(s)
	}
	doc.Text = text.String()
	doc.Limit(InboxTextBytes)
	return doc
}
