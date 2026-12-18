package filesearch

import (
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/fileparser"
)

// Keep a few local citations, not a searchable copy of the document. Passage
// numbers and page numbers come from the authorized reader, including gaps.
type Understanding struct {
	Reference   string                        `json:"reference,omitempty"`
	Summary     string                        `json:"summary"`
	Passages    int                           `json:"passages"`
	Pages       int                           `json:"pages,omitempty"`
	Missing     []int                         `json:"missing,omitempty"`
	Unprocessed int                           `json:"unprocessed,omitempty"`
	Sources     map[string]fileparser.Passage `json:"sources,omitempty"`
}

// A labelled code, not a common word, date or an arbitrary number.
var projectCode = regexp.MustCompile(`(?i)\b(?:project|reference|ref)\s*(?:id|no\.)?\s*[:#]\s*([a-z]{2,12}-[0-9]{2,12})\b`)

var awayCategory = regexp.MustCompile(`(?i)\b(estimate|quote|proposal|invoice|receipt|agreement|contract|statement|letter|report|manual|handbook|plan|note|budget|itinerary)s?\b`)

// Preserve what was said. An unlabelled date remains just a date; filenames,
// modification times and ambiguous numeric month/day orders never enter here.
const month = `(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)`

var awayDate = regexp.MustCompile(`(?i)\b(?:(?:due|deadline|expiry|expiration|renewal|renews|expires|valid until|issued|dated)(?: date)?(?: on| by)?\s*:?\s*)?(\d{4}-\d{2}-\d{2}|` + month + ` \d{1,2},? \d{4}|\d{1,2} ` + month + ` \d{4})\b`)

func statedDate(s string) bool {
	for _, layout := range []string{"2006-01-02", "Jan 2 2006", "January 2 2006", "2 Jan 2006", "2 January 2006"} {
		if _, err := time.Parse(layout, strings.ReplaceAll(s, ",", "")); err == nil {
			return true
		}
	}
	return false
}

func excerpt(p fileparser.Passage, start int) fileparser.Passage {
	text := []rune(p.Text)
	// regexp offsets are bytes. Take enough context for the entire match,
	// without cutting a multibyte character or saving an entire long passage.
	left := max(0, len([]rune(p.Text[:start]))-100)
	p.Text = string(text[left:min(len(text), left+320)])
	return p
}

func opening(text string) string {
	chars := []rune(text)
	for i, c := range chars[:min(200, len(chars))] {
		if (c == '.' || c == '!' || c == '?') && (i+1 == len(chars) || chars[i+1] == ' ') {
			return string(chars[:i+1])
		}
	}
	if len(chars) > 200 {
		return string(chars[:200]) + "…"
	}
	return text
}

func (o *Observation) understand(path string, read fileparser.Reading) {
	name := strings.ReplaceAll(filepath.Base(path), "_", " ")
	if m := awayCategory.FindStringSubmatch(strings.TrimSuffix(name, filepath.Ext(name))); m != nil {
		o.Category, o.CategorySource = strings.ToLower(m[1]), "filename"
	}
	if len(read.Passages) == 0 {
		return
	}
	first := read.Passages[0]
	u := &Understanding{
		Summary: opening(first.Text), Passages: len(read.Passages), Pages: read.Pages,
		Missing: read.Missing, Unprocessed: read.Unprocessed,
		Sources: map[string]fileparser.Passage{"summary": excerpt(first, 0)},
	}
	o.Understanding = u
	seen := map[string]bool{}
	for _, p := range read.Passages {
		if u.Reference == "" {
			if m := projectCode.FindStringSubmatch(p.Text); m != nil {
				u.Reference = strings.ToUpper(m[1])
				source := p
				source.Text = m[0]
				u.Sources["reference"] = source
			}
		}
		if o.CategorySource != "text" {
			if m := awayCategory.FindStringSubmatchIndex(p.Text); m != nil {
				o.Category, o.CategorySource = strings.ToLower(p.Text[m[2]:m[3]]), "text"
				u.Sources["category"] = excerpt(p, m[0])
			}
		}
		if len(o.Dates) == 8 {
			continue
		}
		for _, m := range awayDate.FindAllStringSubmatchIndex(p.Text, -1) {
			label := p.Text[m[0]:m[1]]
			if seen[label] || !statedDate(p.Text[m[2]:m[3]]) {
				continue
			}
			seen[label] = true
			where := fmt.Sprintf("passage %d", p.Number)
			if p.Page != 0 {
				where = fmt.Sprintf("page %d", p.Page)
			}
			if p.OCR {
				where += " · OCR"
			}
			u.Sources[fmt.Sprintf("date:%d", len(o.Dates))] = excerpt(p, m[0])
			o.Dates = append(o.Dates, label+" · "+where)
			if len(o.Dates) == 8 {
				break
			}
		}
	}
	if o.Category == "" {
		o.Category, o.CategorySource = strings.ToUpper(strings.TrimPrefix(filepath.Ext(path), "."))+" document", "filename"
	}
}
