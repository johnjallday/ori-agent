package fileparser

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	_ "image/jpeg"
	"image/png"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/ledongthuc/pdf"
)

const (
	LibraryFileBytes = 8 << 20
	libraryTextBytes = 128 << 10
	libraryPDFMode   = "--ori-private-library-pdf"
)

// Passage numbers are one-based across a version. Only PDFs have page numbers.
type Passage struct {
	Number int    `json:"passage"`
	Page   int    `json:"page,omitempty"`
	OCR    bool   `json:"ocr,omitempty"`
	Text   string `json:"text"`
}
type Reading struct {
	Status   string    `json:"status"`
	Pages    int       `json:"pages,omitempty"`
	Missing  []int     `json:"missing_pages,omitempty"`
	Passages []Passage `json:"passages,omitempty"`
}

func SupportsLibraryFile(name string) bool {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".png", ".jpg", ".jpeg":
		return true
	}
	return SupportsReviewFile(name)
}

// ReadLibraryFile only accepts already authorized bytes. Page rendering and
// recognition run separately so an OCR failure cannot discard ordinary text.
func ReadLibraryFile(ctx context.Context, name string, data []byte) Reading {
	r := Reading{Status: "unreadable"}
	if !SupportsLibraryFile(name) {
		r.Status = "unsupported"
		return r
	}
	if len(data) > LibraryFileBytes || ctx.Err() != nil {
		return r
	}
	budget := libraryTextBytes
	partial := false
	add := func(text string, page int, ocr bool) bool {
		if !utf8.ValidString(text) || strings.ContainsRune(text, 0) {
			return false
		}
		text = strings.Join(strings.Fields(text), " ")
		if len(text) > budget {
			partial = true
			for budget > 0 && !utf8.RuneStart(text[budget]) {
				budget--
			}
			text = text[:budget]
		}
		if text == "" {
			return false
		}
		budget -= len(text)
		// Overlap a little so a clause spanning a chunk boundary stays findable.
		chars := []rune(text)
		for len(chars) > 0 {
			n := min(len(chars), 1000)
			r.Passages = append(r.Passages, Passage{len(r.Passages) + 1, page, ocr, string(chars[:n])})
			if n == len(chars) {
				break
			}
			chars = chars[n-128:]
		}
		return true
	}
	switch strings.ToLower(filepath.Ext(name)) {
	case ".pdf":
		var pages libraryPages
		if json.Unmarshal(libraryPDF(ctx, data, 0), &pages) != nil || pages.Total < 1 {
			return r
		}
		r.Pages = pages.Total
		partial = pages.Total > len(pages.Text)
		attempts := 0
		for i, text := range pages.Text {
			if add(text, i+1, false) {
				continue
			}
			if budget > 0 && attempts < 8 && ctx.Err() == nil {
				attempts++
				if add(recognize(ctx, libraryPDF(ctx, data, i+1)), i+1, true) {
					continue
				}
			}
			r.Missing = append(r.Missing, i+1)
		}
	case ".png", ".jpeg", ".jpg":
		// Decode and re-encode first. Never let a mislabeled image be interpreted
		// as a list of local filenames by the OCR process.
		c, _, err := image.DecodeConfig(bytes.NewReader(data))
		if err != nil || c.Height < 1 || c.Width < 1 || c.Width > 12000000/c.Height {
			return r
		}
		img, _, err := image.Decode(bytes.NewReader(data))
		if err != nil {
			return r
		}
		var b bytes.Buffer
		if png.Encode(&b, img) == nil {
			add(recognize(ctx, b.Bytes()), 0, true)
		}
	default:
		text, _, err := ExtractText(name, data)
		if err == nil {
			add(text, 0, false)
		}
	}
	if len(r.Passages) > 0 {
		r.Status = "readable"
		if partial || len(r.Missing) > 0 {
			r.Status = "partial"
		}
	}
	return r
}

func recognize(ctx context.Context, pngData []byte) string {
	if len(pngData) == 0 {
		return ""
	}
	for _, path := range []string{"/opt/homebrew/bin/tesseract", "/usr/local/bin/tesseract", "/usr/bin/tesseract"} {
		if _, err := os.Stat(path); err != nil {
			continue
		}
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, path, "stdin", "stdout", "-l", "eng", "--psm", "6") // #nosec G204 G702 -- fixed local executable candidates, image bytes only on stdin.
		cmd.Env = []string{"OMP_THREAD_LIMIT=1"}
		return string(workerOutput(cmd, pngData, libraryTextBytes))
	}
	return ""
}

func workerOutput(cmd *exec.Cmd, input []byte, limit int64) []byte {
	cmd.Stdin = bytes.NewReader(input)
	pipe, err := cmd.StdoutPipe()
	if err != nil || cmd.Start() != nil {
		return nil
	}
	raw, err := io.ReadAll(io.LimitReader(pipe, limit+1))
	if err != nil || int64(len(raw)) > limit {
		_ = cmd.Process.Kill()
		raw = nil
	}
	if cmd.Wait() != nil {
		return nil
	}
	return raw
}

type libraryPages struct {
	Total int
	Text  []string
}

func libraryPDF(ctx context.Context, data []byte, page int) []byte {
	exe, err := os.Executable()
	if err != nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, libraryPDFMode, strconv.Itoa(page)) // #nosec G204 G702 -- self executable with a numeric page, no user-supplied path.
	cmd.Env = []string{"GOMEMLIMIT=48MiB", "GOMAXPROCS=1", "GOTRACEBACK=none"}
	return workerOutput(cmd, data, 4<<20)
}

func extractLibraryPDF(data []byte, page int, out io.Writer) int {
	if page > 0 {
		b := renderLibraryPage(data, page)
		if _, err := out.Write(b); len(b) == 0 || err != nil {
			return 2
		}
		return 0
	}
	r, err := pdf.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return 2
	}
	pages := libraryPages{Total: r.NumPage()}
	size := 0
	for i := 1; i <= min(pages.Total, 64) && size <= libraryTextBytes; i++ {
		text := libraryPageText(r, i)
		size += len(text)
		pages.Text = append(pages.Text, text[:min(len(text), libraryTextBytes+1)])
	}
	if json.NewEncoder(out).Encode(pages) != nil {
		return 2
	}
	return 0
}
func libraryPageText(r *pdf.Reader, i int) (text string) {
	defer func() {
		if recover() != nil {
			text = ""
		}
	}()
	p := r.Page(i)
	if p.V.IsNull() {
		return ""
	}
	text, err := p.GetPlainText(nil)
	if err != nil || !utf8.ValidString(text) {
		return ""
	}
	return text
}
