package homecategories

import (
	"encoding/json"
	"errors"
	"io"
	"path/filepath"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/sensitive"
)

const (
	maxFolders   = 100
	retryFolders = 20
)

// Refinement is a local checklist. Only Payload can turn a selection into
// model input. Neither the browser nor the model supplies paths to read.
type Refinement struct {
	Limit      int         `json:"limit"`
	RetryLimit int         `json:"retry_limit"`
	Folders    []Candidate `json:"folders"`
	Categories []string    `json:"categories,omitempty"`
	Examples   []Example   `json:"examples,omitempty"`
}

type Candidate struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type Example struct {
	Name     string `json:"name"`
	Category string `json:"category"`
}

func plainLabel(s string, limit int) bool {
	if s == "" || strings.TrimSpace(s) != s || !utf8.ValidString(s) || utf8.RuneCountInString(s) > limit {
		return false
	}
	return !strings.ContainsAny(s, "/\\") && !strings.ContainsFunc(s, func(r rune) bool {
		return unicode.In(r, unicode.Cc, unicode.Cf, unicode.Zl, unicode.Zp)
	}) && !sensitive.ContainsSecretLikeText(s)
}

func (d Document) Refinement() Refinement {
	p := Refinement{Limit: maxFolders, RetryLimit: retryFolders, Folders: []Candidate{}}
	for _, name := range d.Review.Categories {
		if len(p.Categories) < 30 && plainLabel(name, 60) {
			p.Categories = append(p.Categories, name)
		}
	}
	for _, f := range d.Review.Folders {
		name := filepath.Base(f.Path)
		// Older saved scans can still contain generated directories.
		if !plainLabel(name, 160) || folderdigest.IsGeneratedDirectory(name) {
			continue
		}
		correction, decided := d.Corrections[f.ID]
		switch {
		case !decided && f.Category == "":
			p.Folders = append(p.Folders, Candidate{f.ID, name})
		case decided && correction == f.Category && plainLabel(correction, 60) && len(p.Examples) < 10:
			p.Examples = append(p.Examples, Example{name, correction})
		}
	}
	return p
}

type Selection struct {
	IDs          []string `json:"ids"`
	Categories   bool     `json:"categories"`
	Examples     bool     `json:"examples"`
	RetrySmaller bool     `json:"retry_smaller"`
}

// Batches validates the whole approval before sending the first name.
// References in an answer are local to its batch.
func (p Refinement) Batches(s Selection) ([]Selection, error) {
	if len(s.IDs) == 0 || len(s.IDs) > len(p.Folders) {
		return nil, ErrEdit
	}
	available := make(map[string]bool, len(p.Folders))
	for _, f := range p.Folders {
		available[f.ID] = true
	}
	for _, id := range s.IDs {
		if !available[id] {
			return nil, ErrEdit
		}
		delete(available, id)
	}
	return s.split(maxFolders), nil
}

func (s Selection) split(limit int) []Selection {
	var batches []Selection
	for ids := range slices.Chunk(s.IDs, limit) {
		batch := s
		batch.IDs = ids
		batches = append(batches, batch)
	}
	return batches
}

// SmallerBatches can only subdivide an approved batch once.
func (s Selection) SmallerBatches() []Selection {
	if !s.RetrySmaller || len(s.IDs) <= retryFolders {
		return nil
	}
	s.RetrySmaller = false
	return s.split(retryFolders)
}

// Folder numbers refer only to the order of this one request. Identical
// names in different locations remain independently reviewable.
func (p Refinement) Payload(s Selection) (string, error) {
	if len(s.IDs) == 0 || len(s.IDs) > maxFolders {
		return "", ErrEdit
	}
	var input struct {
		Folders    []string  `json:"folders"`
		Categories []string  `json:"categories,omitempty"`
		Examples   []Example `json:"examples,omitempty"`
	}
	names := make(map[string]string, len(p.Folders))
	for _, f := range p.Folders {
		names[f.ID] = f.Name
	}
	for _, id := range s.IDs {
		if names[id] == "" {
			return "", ErrEdit
		}
		input.Folders = append(input.Folders, names[id])
		delete(names, id)
	}
	if s.Categories {
		input.Categories = p.Categories
	}
	if s.Examples {
		input.Examples = p.Examples
	}
	data, err := json.Marshal(input)
	return string(data), err
}

type Suggestion struct {
	ID       string `json:"id"`
	Category string `json:"category"`
	Reason   string `json:"reason"`
}

var errReply = errors.New("invalid categorization reply")

func categoryLabel(names []string, name string) (string, bool) {
	if !plainLabel(name, 60) || !validName(nil, name) || name == "." || name == ".." {
		return "", false
	}
	for _, n := range names {
		if strings.EqualFold(n, name) {
			return n, true
		}
	}
	return name, true
}

// ParseSuggestions accepts a partial answer, but never a second assignment,
// a reference outside the selection or a command in place of a proposal.
func (s Selection) ParseSuggestions(reply string) ([]Suggestion, error) {
	var answer struct {
		Suggestions []struct {
			Folder   int    `json:"folder"`
			Category string `json:"category"`
			Reason   string `json:"reason"`
		} `json:"suggestions"`
	}
	// Allow the same bounded space per 20 suggestions for longer replies.
	groups := (len(s.IDs) + retryFolders - 1) / retryFolders
	if len(reply) > groups*(24<<10) || !utf8.ValidString(reply) {
		return nil, errReply
	}
	// Some local models wrap an otherwise exact JSON reply in a code block.
	reply = strings.TrimSpace(reply)
	if strings.HasPrefix(reply, "```json\n") && strings.HasSuffix(reply, "\n```") {
		reply = strings.TrimSuffix(strings.TrimPrefix(reply, "```json\n"), "\n```")
	}
	dec := json.NewDecoder(strings.NewReader(reply))
	dec.DisallowUnknownFields()
	if dec.Decode(&answer) != nil || dec.Decode(new(any)) != io.EOF || answer.Suggestions == nil || len(answer.Suggestions) > len(s.IDs) {
		return nil, errReply
	}
	out := make([]Suggestion, 0, len(answer.Suggestions))
	seen := map[int]bool{}
	for _, row := range answer.Suggestions {
		name, ok := categoryLabel(nil, strings.TrimSpace(row.Category))
		if !ok || row.Folder < 1 || row.Folder > len(s.IDs) || seen[row.Folder] || !plainLabel(row.Reason, 160) {
			return nil, errReply
		}
		seen[row.Folder] = true
		out = append(out, Suggestion{s.IDs[row.Folder-1], name, row.Reason})
	}
	return out, nil
}

type Assignment struct {
	ID       string `json:"id"`
	Category string `json:"category"`
}

// Apply is a single local edit. The user may change every proposed name.
// Explanations and unaccepted suggestions never enter the document.
func (d *Document) Apply(rows []Assignment) error {
	if d.Review.Revision == "" || len(rows) == 0 || len(rows) > len(d.Review.Folders) {
		return ErrEdit
	}
	available := map[string]bool{}
	for _, f := range d.Refinement().Folders {
		available[f.ID] = true
	}
	r := &d.Review
	names := slices.Clone(r.Categories)
	u := undoEdit{Categories: r.Categories, Created: slices.Clone(d.Created), Previous: map[string]string{}, LastRefinementSize: r.LastRefinementSize}
	changes := map[string]string{}
	for _, row := range rows {
		name, ok := categoryLabel(names, strings.TrimSpace(row.Category))
		if !ok || !available[row.ID] {
			return ErrEdit
		}
		delete(available, row.ID)
		if !slices.Contains(names, name) {
			names = append(names, name)
		}
		changes[row.ID] = name
		u.Previous[row.ID] = ""
		u.Automatic = append(u.Automatic, row.ID)
	}
	r.LastRefinementSize = len(rows)
	d.Created = append(d.Created, names[len(r.Categories):]...)
	slices.Sort(names)
	r.Categories = names
	for i, f := range r.Folders {
		if name, ok := changes[f.ID]; ok {
			r.Folders[i].Category = name
			d.Corrections[f.ID] = name
		}
	}
	d.recordUndo(u)
	return nil
}
