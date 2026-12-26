package fileparser

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// Only the private worker opens a PDF. Its caller chooses the limits, never
// the document or a request parameter. Empty slots retain original page IDs.
type pdfLimits struct {
	mode        string
	pages, text int
	wall        time.Duration
}

type pdfPages struct {
	Total     int
	Text      []string
	Truncated bool
	Problem   string
	// The parent fills only empty page slots. The native worker cannot
	// assert successful recognition or change the OCR budget.
	recognized  map[int]bool
	unprocessed map[int]bool
}

const (
	PDFProtected   = "protected PDF"
	PDFUnreadable  = "unreadable PDF"
	PDFUnavailable = "PDF reader unavailable"
	PDFTimeout     = "PDF read timed out"
)

// workerEnv is all a worker is told. Only a binary built with the race detector
// reads GORACE, and under go test -race the worker is one: the test binary,
// started again. Its detector otherwise sleeps a second as the worker exits,
// after the answer is written and inside the worker's wall.
func workerEnv() []string {
	return []string{"GOMEMLIMIT=48MiB", "GOMAXPROCS=1", "GOTRACEBACK=none", "GORACE=atexit_sleep_ms=0"}
}

func runPDFWorker(ctx context.Context, data []byte, wall time.Duration, args ...string) ([]byte, string) {
	exe, err := os.Executable()
	if err != nil {
		return nil, PDFUnavailable
	}
	ctx, cancel := context.WithTimeout(ctx, wall)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, args...) // #nosec G204 G702 -- this binary, fixed private mode and numeric page only; approved bytes on stdin.
	cmd.Env = workerEnv()
	var limit int64 = 3 << 20
	if args[0] == libraryPDFMode {
		limit = 4 << 20 // existing ceiling for the optional legacy PNG path
	}
	raw := workerOutput(cmd, data, limit)
	if ctx.Err() == context.DeadlineExceeded {
		return nil, PDFTimeout
	}
	if len(raw) == 0 {
		return nil, PDFUnreadable
	}
	return raw, ""
}

func readPDFText(ctx context.Context, data []byte, limits pdfLimits, scanning func(page, total int)) pdfPages {
	raw, problem := runPDFWorker(ctx, data, limits.wall, limits.mode)
	if problem != "" {
		return pdfPages{Problem: problem}
	}
	var pages pdfPages
	if json.Unmarshal(raw, &pages) != nil || len(pages.Text) > min(limits.pages, pages.Total) || (pages.Total < 1 && pages.Problem == "") {
		return pdfPages{Problem: PDFUnreadable}
	}
	if nativePDF && pages.Problem == "" {
		pages.fillScans(ctx, limits.text, func(page int) ocrResult {
			if scanning != nil {
				scanning(page, pages.Total)
			}
			return readScan(ctx, data, limits.mode, page)
		})
	}
	return pages
}

func extractPDFPages(data []byte, limits pdfLimits, out io.Writer) int {
	if json.NewEncoder(out).Encode(openPDFPages(data, limits)) != nil {
		return 2
	}
	return 0
}

func collectPDFPages(total int, limits pdfLimits, pageText func(int) string) pdfPages {
	if total < 1 {
		return pdfPages{Problem: PDFUnreadable}
	}
	pages := pdfPages{Total: total}
	remaining := limits.text
	for i := 1; i <= min(total, limits.pages) && remaining > 0; i++ {
		text := pageText(i)
		if len(text) > remaining {
			text = utf8Prefix(text, remaining)
			pages.Truncated = true
			if text == "" {
				break // clipped UTF-8 scalar, not a scan candidate
			}
		}
		pages.Text = append(pages.Text, text)
		remaining -= len(text)
		if pages.Truncated {
			break
		}
	}
	pages.Truncated = pages.Truncated || len(pages.Text) < total
	return pages
}

func utf8Prefix(text string, n int) string {
	for n > 0 && n < len(text) && !utf8.RuneStart(text[n]) {
		n--
	}
	return text[:min(len(text), n)]
}

// A title, page number or one syllable can be the whole page. Reject a
// missing/broken character map, not short lines or unfamiliar alphabets.
func usablePDFText(text string) string {
	text = strings.TrimSpace(text)
	bad, visible := 0, 0
	for _, r := range text {
		switch {
		case unicode.IsSpace(r):
		case r == utf8.RuneError || unicode.IsControl(r) || unicode.Is(unicode.Co, r):
			bad++
		case unicode.IsPrint(r):
			visible++
		}
	}
	if visible == 0 || bad*4 >= visible+bad {
		return ""
	}
	return strings.ReplaceAll(text, "\x00", "")
}
