package fileparser

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/ledongthuc/pdf"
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

type InboxDocument struct {
	Text      string
	Pages     int
	Missing   int
	Truncated bool
}

// Limit keeps the provider's shared text budget on a UTF-8 boundary.
func (d *InboxDocument) Limit(n int) {
	n = max(0, n)
	if len(d.Text) <= n {
		return
	}
	for n > 0 && !utf8.RuneStart(d.Text[n]) {
		n--
	}
	d.Text = strings.Clone(d.Text[:n]) // don't retain a multi-MiB source slice
	d.Truncated = true
}

// ReadInboxDocument receives only bytes from an already authorized handle.
// PDF decoding must never run in the HTTP process, even for a small file.
func ReadInboxDocument(ctx context.Context, name string, data []byte) InboxDocument {
	if ctx.Err() != nil || len(data) > InboxFileBytes || !SupportsReviewFile(name) {
		return InboxDocument{}
	}
	if strings.EqualFold(filepath.Ext(name), ".pdf") {
		exe, err := os.Executable()
		if err != nil {
			return InboxDocument{}
		}
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, exe, inboxPDFMode) // #nosec G204 G702 -- fixed private mode of this binary; only document bytes on stdin.
		cmd.Env = []string{"GOMEMLIMIT=48MiB", "GOMAXPROCS=1", "GOTRACEBACK=none"}
		var doc InboxDocument
		if json.Unmarshal(workerOutput(cmd, data, 3<<20), &doc) != nil || doc.Pages < 1 || len(doc.Text) > InboxTextBytes {
			return InboxDocument{}
		}
		return doc
	}
	text, _, err := ExtractText(name, data)
	if err != nil || !utf8.ValidString(text) || strings.IndexByte(text, 0) >= 0 {
		return InboxDocument{}
	}
	doc := InboxDocument{Text: strings.TrimSpace(text)}
	doc.Limit(InboxTextBytes)
	return doc
}

func extractInboxPDF(data []byte, out io.Writer) int {
	r, err := pdf.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil || r.NumPage() < 1 {
		return 2
	}
	doc := InboxDocument{Pages: r.NumPage()}
	doc.Truncated = doc.Pages > inboxPDFPages
	var text strings.Builder
	for page := 1; page <= min(doc.Pages, inboxPDFPages); page++ {
		s := strings.TrimSpace(libraryPageText(r, page))
		if s == "" || strings.IndexByte(s, 0) >= 0 {
			doc.Missing++
			continue
		}
		if text.Len() > 0 {
			text.WriteString("\n\n")
		}
		text.WriteString(s[:min(len(s), InboxTextBytes+1)])
		if text.Len() > InboxTextBytes {
			break
		}
	}
	doc.Text = text.String()
	doc.Limit(InboxTextBytes)
	if json.NewEncoder(out).Encode(doc) != nil {
		return 2
	}
	return 0
}
