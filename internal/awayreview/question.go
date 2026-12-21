package awayreview

import (
	"context"
	"encoding/json"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/fileparser"
	"github.com/johnjallday/ori-agent/internal/filesearch"
)

// The editable interpretation, never the original free-form prompt. Types
// are alternatives; every other term is required. Dates are literal ISO days
// or years, not guesses about the meaning of a filesystem timestamp.
type Criteria struct {
	Types       []string `json:"types"`
	Identifiers []string `json:"identifiers"`
	Keywords    []string `json:"keywords"`
	Dates       []string `json:"dates"`
	DateMode    string   `json:"date_mode"`
}

func (q Criteria) valid() bool {
	n := len(q.Types) + len(q.Identifiers) + len(q.Keywords) + len(q.Dates)
	if n < 1 || n > 12 {
		return false
	}
	for _, group := range [][]string{q.Types, q.Identifiers, q.Keywords} {
		for _, term := range group {
			if term == "" || utf8.RuneCountInString(term) > 64 || strings.Join(strings.Fields(term), " ") != term || strings.IndexFunc(term, unicode.IsControl) >= 0 {
				return false
			}
		}
	}
	if len(q.Dates) == 0 {
		return q.DateMode == ""
	}
	switch q.DateMode {
	case "mentioned", "tax", "issued", "modified":
	default:
		return false
	}
	for _, date := range q.Dates {
		layout := "2006"
		if len(date) != 4 && q.DateMode != "tax" {
			layout = time.DateOnly
		}
		if _, err := time.Parse(layout, date); err != nil {
			return false
		}
	}
	return true
}

type scanEvidence struct {
	Filename []string             `json:"filename,omitempty"`
	Modified string               `json:"modified,omitempty"`
	Quotes   []fileparser.Passage `json:"quotes,omitempty"`
}

type criterion struct {
	pattern *regexp.Regexp
	label   string
}

type question struct {
	terms    []criterion
	modified []string
}

func compileQuestion(q *Criteria) *question {
	if q == nil {
		return nil
	}
	match := &question{}
	add := func(label, pattern string) {
		re := regexp.MustCompile(`(?i)(?:^|[^\pL\pN])(` + pattern + `)(?:$|[^\pL\pN])`)
		match.terms = append(match.terms, criterion{re, label})
	}
	if len(q.Types) > 0 {
		var alternatives []string
		for _, typ := range q.Types {
			alternatives = append(alternatives, regexp.QuoteMeta(typ)+`s?`)
		}
		add(strings.Join(q.Types, " or "), strings.Join(alternatives, "|"))
	}
	for _, id := range q.Identifiers {
		add(id, regexp.QuoteMeta(id))
	}
	for _, word := range q.Keywords {
		pattern := regexp.QuoteMeta(word)
		if strings.EqualFold(word, "tax") {
			pattern += `(?:es)?`
		}
		add(word, pattern)
	}
	for _, date := range q.Dates {
		switch q.DateMode {
		case "modified":
			match.modified = append(match.modified, date)
		case "tax":
			add("tax year "+date, `(?:tax(?:es| year)?[ :_-]+`+date+`|`+date+`[ _-]+tax(?:es| year)?)`)
		case "issued":
			add("issued "+date, `(?:issued(?: on)?|invoice date)[ :_-]+`+date)
		default:
			add(date, date)
		}
	}
	return match
}

// A name can fill a gap but never upgrades to textual support. Look across
// all parsed passages, not only the opening or Away's selected sources.
func (q *question) match(f filesearch.AwayFile, passages []fileparser.Passage) *scanEvidence {
	if q == nil {
		return nil
	}
	e := &scanEvidence{}
	for _, date := range q.modified {
		e.Modified = time.Unix(0, f.Modified).UTC().Format(time.DateOnly)
		if !strings.HasPrefix(e.Modified, date) {
			return nil
		}
	}
	name := filepath.Base(f.Path)
	for _, term := range q.terms {
		found := false
		for i, p := range passages {
			// Adjacent chunks overlap by 128 characters. Ignore clipped
			// edge words so a fragment cannot stand in for a complete term.
			if i > 0 && passages[i-1].Page == p.Page {
				_, p.Text, _ = strings.Cut(p.Text, " ")
			}
			if i+1 < len(passages) && passages[i+1].Page == p.Page {
				p.Text = p.Text[:max(0, strings.LastIndexByte(p.Text, ' '))]
			}
			loc := term.pattern.FindStringSubmatchIndex(p.Text)
			if loc == nil {
				continue
			}
			start := max(0, utf8.RuneCountInString(p.Text[:loc[2]])-80)
			text := []rune(p.Text)
			p.Text = string(text[start:min(start+240, len(text))])
			if len(e.Quotes) == 0 || e.Quotes[len(e.Quotes)-1] != p {
				e.Quotes = append(e.Quotes, p)
			}
			found = true
			break
		}
		if !found {
			if !term.pattern.MatchString(name) {
				return nil
			}
			e.Filename = append(e.Filename, term.label)
		}
	}
	return e
}

// A pause or crash must not leave a finished checkpoint without its hit.
func (s *Service) checkpoint(ctx context.Context, owner, id string, sel Selection, path string, status int, data string, hit *scanEvidence) error {
	const update = `UPDATE away_files SET priority=?,result=? WHERE owner=? AND scope=? AND run=? AND path=? AND contents=?`
	args := []any{status, data, owner, sel.Proof, id, path, sel.Contents}
	if hit == nil {
		_, err := s.db.ExecContext(ctx, update, args...)
		return err
	}
	evidence, err := json.Marshal(hit)
	if err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err = changedOne(tx.ExecContext(ctx, update, args...)); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO away_scan_hits(owner,scope,run,path,contents,evidence) VALUES(?,?,?,?,?,?)`, owner, sel.Proof, id, path, sel.Contents, string(evidence)); err != nil {
		return err
	}
	return tx.Commit()
}
