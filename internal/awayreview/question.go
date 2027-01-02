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
	Status   string               `json:"status"`
	Filename []string             `json:"filename,omitempty"`
	Modified string               `json:"modified,omitempty"`
	Quotes   []fileparser.Passage `json:"quotes,omitempty"`
}

type criterion struct {
	pattern    *regexp.Regexp
	label      string
	identifier bool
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
		re := regexp.MustCompile(`(?i)(?:` + pattern + `)`)
		match.terms = append(match.terms, criterion{pattern: re, label: label})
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
		match.terms[len(match.terms)-1].identifier = true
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

// Check actual character boundaries, including punctuation in dense CSVs.
// A clipped edge is not a word boundary. The adjacent overlapping passage
// will contain the complete term unless the parser itself stopped short.
func (c criterion) position(text string, clippedLeft, clippedRight bool) int {
	for _, loc := range c.pattern.FindAllStringIndex(text, -1) {
		left, right := text[:loc[0]], text[loc[1]:]
		if (left == "" && clippedLeft) || (right == "" && clippedRight) {
			continue
		}
		before, _ := utf8.DecodeLastRuneInString(left)
		after, _ := utf8.DecodeRuneInString(right)
		if unicode.IsLetter(before) || unicode.IsNumber(before) || unicode.IsLetter(after) || unicode.IsNumber(after) {
			continue
		}
		if c.identifier && (strings.ContainsRune("-_/", before) || strings.ContainsRune("-_/", after)) {
			continue
		}
		return loc[0]
	}
	return -1
}

// A name can fill a gap but never upgrades to textual support. Look across
// all parsed passages, not only the opening or Away's selected sources.
func (q *question) match(f filesearch.AwayFile, passages []fileparser.Passage, partial bool) *scanEvidence {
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
			left := i > 0 && passages[i-1].Page == p.Page
			right := (i+1 < len(passages) && passages[i+1].Page == p.Page) || (partial && i+1 == len(passages))
			pos := term.position(p.Text, left, right)
			if pos < 0 {
				continue
			}
			start := max(0, utf8.RuneCountInString(p.Text[:pos])-80)
			text := []rune(p.Text)
			p.Text = string(text[start:min(start+240, len(text))])
			if len(e.Quotes) == 0 || e.Quotes[len(e.Quotes)-1] != p {
				e.Quotes = append(e.Quotes, p)
			}
			found = true
			break
		}
		if !found {
			if term.position(name, false, false) < 0 {
				return nil
			}
			e.Filename = append(e.Filename, term.label)
		}
	}
	return e
}

func (run session) requiresClaim() bool {
	return run.Criteria != nil || run.chosen() || run.Categories != nil
}

// In another process Stop cannot cancel this worker's context. Question and
// one-time scans require the exact session before reads and at checkpoint.
func (run session) checkSession(ctx context.Context, db queryRower, owner string) error {
	if run.chosen() && (!isScan(run.ID) || run.Selected[0].Proof != run.ID) {
		return ErrChanged
	}
	if !run.requiresClaim() {
		return nil
	}
	var active bool
	if err := db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM away_sessions WHERE owner=? AND session=?)`, owner, run.persisted).Scan(&active); err != nil {
		return err
	}
	if !active || run.State == "complete" {
		return ErrChanged
	}
	return nil
}

// A pause or crash must not leave a finished checkpoint without its hit.
func (s *Service) checkpoint(ctx context.Context, owner string, run session, sel Selection, path string, status int, data string, hit *scanEvidence) error {
	id := run.ID
	const update = `UPDATE away_files SET priority=?,result=? WHERE owner=? AND scope=? AND run=? AND path=? AND contents=?`
	args := []any{status, data, owner, sel.Proof, id, path, sel.Contents}
	if !run.requiresClaim() {
		_, err := s.db.ExecContext(ctx, update, args...)
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := run.checkSession(ctx, tx, owner); err != nil {
		return err
	}
	if err = changedOne(tx.ExecContext(ctx, update+` AND priority<?`, append(args, finished)...)); err != nil {
		return err
	}
	if hit == nil {
		return tx.Commit()
	}
	evidence, err := json.Marshal(hit)
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO away_scan_hits(owner,scope,run,path,contents,evidence) VALUES(?,?,?,?,?,?)`, owner, sel.Proof, id, path, sel.Contents, string(evidence)); err != nil {
		return err
	}
	return tx.Commit()
}
