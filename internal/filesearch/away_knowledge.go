package filesearch

import (
	"fmt"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/fileparser"
)

// Keep a few local citations, not a searchable copy of the document. Passage
// numbers and page numbers come from the authorized reader, including gaps.
type Understanding struct {
	Reference        string                        `json:"reference,omitempty"`
	ReferenceChecked bool                          `json:"reference_checked,omitempty"`
	Summary          string                        `json:"summary"`
	Passages         int                           `json:"passages"`
	Pages            int                           `json:"pages,omitempty"`
	Missing          []int                         `json:"missing,omitempty"`
	Unprocessed      int                           `json:"unprocessed,omitempty"`
	Sources          map[string]fileparser.Passage `json:"sources,omitempty"`
}

// A labelled code, not a common word, date or an arbitrary number.
// Capture the label without its delimiter. A word boundary alone also
// matches a prefix of compound references like OAK-413-01 or OAK-413/02.
var projectCode = regexp.MustCompile(`(?i)\b((?:project|reference|ref)\s*(?:id|no\.)?\s*[:#]\s*([a-z]{2,12}-[0-9]{2,12}))(?:$|[\s,;!?)\]}]|\.(?:\s|$))`)

// CitedReference accepts only a complete labeled clue from a saved passage.
// Do not infer a connection from an uncited or older bare code.
func (u *Understanding) CitedReference() string {
	if u == nil || !u.ReferenceChecked || u.Reference == "" {
		return ""
	}
	p := u.Sources["reference"]
	if m := projectCode.FindStringSubmatch(p.Text); p.Number > 0 && m != nil && m[1] == p.Text && strings.ToUpper(m[2]) == u.Reference {
		return u.Reference
	}
	return ""
}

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
	if len(read.Passages) == 0 && read.Pages == 0 {
		return
	}
	u := &Understanding{
		Passages: len(read.Passages), Pages: read.Pages,
		Missing: read.Missing, Unprocessed: read.Unprocessed,
	}
	o.Understanding = u
	if len(read.Passages) == 0 {
		return
	}
	first := read.Passages[0]
	u.Summary = opening(first.Text)
	u.Sources = map[string]fileparser.Passage{"summary": excerpt(first, 0)}
	var dates dateCandidates
	for i, p := range read.Passages {
		// Chunks overlap by 128 runes. Avoid treating a clipped word as a
		// complete code, category or date; use the adjacent chunk instead.
		if i > 0 && read.Passages[i-1].Page == p.Page {
			_, p.Text, _ = strings.Cut(p.Text, " ")
		}
		if i+1 < len(read.Passages) && read.Passages[i+1].Page == p.Page {
			p.Text = p.Text[:max(0, strings.LastIndexByte(p.Text, ' '))]
		}
		if u.Reference == "" {
			if m := projectCode.FindStringSubmatch(p.Text); m != nil {
				u.Reference = strings.ToUpper(m[2])
				u.ReferenceChecked = true
				source := p
				source.Text = m[1]
				u.Sources["reference"] = source
			}
		}
		if o.CategorySource != "text" {
			if m := awayCategory.FindStringSubmatchIndex(p.Text); m != nil {
				o.Category, o.CategorySource = strings.ToLower(p.Text[m[2]:m[3]]), "text"
				u.Sources["category"] = excerpt(p, m[0])
			}
		}
		dates.collect(p)
	}
	dates.publish(o)
	if o.Category == "" {
		o.Category, o.CategorySource = strings.ToUpper(strings.TrimPrefix(filepath.Ext(path), "."))+" document", "filename"
	}
}

const dateLimit = 8

type dateCandidate struct {
	label string
	quote fileparser.Passage
}

// Reserve room for explicit terms even after a page of historical dates.
// Bound both the temporary selection and the citations retained on disk.
type dateCandidates [3][]dateCandidate

func (dates *dateCandidates) collect(p fileparser.Passage) {
	for _, m := range awayDate.FindAllStringSubmatchIndex(p.Text, -1) {
		label := p.Text[m[0]:m[1]]
		priority := 0
		if m[0] == m[2] {
			priority = 2
		} else if strings.HasPrefix(strings.ToLower(label), "issued") || strings.HasPrefix(strings.ToLower(label), "dated") {
			priority = 1
		}
		group := dates[priority]
		if len(group) == dateLimit || !statedDate(p.Text[m[2]:m[3]]) {
			continue
		}
		if !slices.ContainsFunc(group, func(d dateCandidate) bool { return d.label == label }) {
			dates[priority] = append(group, dateCandidate{label, excerpt(p, m[0])})
		}
	}
}

func (dates dateCandidates) publish(o *Observation) {
	for _, group := range dates {
		for _, d := range group {
			if len(o.Dates) == dateLimit {
				return
			}
			where := fmt.Sprintf("passage %d", d.quote.Number)
			if d.quote.Page != 0 {
				where = fmt.Sprintf("page %d", d.quote.Page)
			}
			if d.quote.OCR {
				where += " · OCR"
			}
			o.Understanding.Sources[fmt.Sprintf("date:%d", len(o.Dates))] = d.quote
			o.Dates = append(o.Dates, d.label+" · "+where)
		}
	}
}
