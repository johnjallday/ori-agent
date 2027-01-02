package homecategories

import (
	"context"
	"path/filepath"
	"slices"
	"strings"
	"unicode"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

// GoalHint is computed for one picker. The underlying identity stays on the
// host and must be exchanged for a short-lived choice before it leaves here.
type GoalHint struct {
	Folder Location
	Reason string
}

func wordsOf(name string) []string {
	return strings.FieldsFunc(strings.ToLower(name), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	})
}

func goalTerms(category string) map[string]bool {
	rule, _ := rules(category)
	terms := map[string]bool{}
	for _, word := range wordsOf(category + " " + rule.words) {
		switch word {
		case "projects", "project", "production", "sessions", "development", "and", "my", "work", "files", "folder", "folders", "the", "for", "edits", "exports":
			continue
		}
		if len(word) >= 3 {
			terms[word] = true
		}
	}
	if categoryKind(category) == "music" {
		for _, word := range []string{"album", "recording", "studio", "song"} {
			terms[word] = true
		}
		for _, marker := range folderdigest.Markers {
			if marker.Shape == folderdigest.ShapeAudio && marker.ProjectFormat != "" {
				app := folderdigest.ProjectFormatAppName(marker.ProjectFormat)
				if parts := wordsOf(app); len(parts) != 0 && len(parts[0]) >= 4 {
					terms[parts[0]] = true
				}
			}
		}
	}
	return terms
}

// GoalHints matches whole words in already reviewed names only. A missing
// correction and an explicit move to Ungrouped are different decisions.
// A non-nil selection narrows this visit to the names kept in discovery.
func (d Document) GoalHints(ctx context.Context, b Boundary, selection []string) ([]GoalHint, bool) {
	b.Excluded = d.Looks[b.Category].Excluded
	selected := make(map[string]bool, len(selection))
	for _, id := range selection {
		selected[id] = true
	}
	terms := goalTerms(b.Category)
	var hints []GoalHint
	var skipped bool
	for _, f := range d.Review.Folders {
		if ctx.Err() != nil || len(hints) >= maxLookFolders {
			return hints, true
		}
		loc := Location{Path: f.Path, ID: f.ID}
		if b.excluded(loc) || d.Dismissals[b.Category][f.ID] {
			continue
		}
		reason := "Grouped here in Categories"
		if f.Category != b.Category {
			_, decided := d.Corrections[f.ID]
			name := filepath.Base(f.Path)
			if f.Category != "" || decided || (selection != nil && !selected[f.ID]) ||
				!plainLabel(name, 160) || folderdigest.IsSkippedTree(name) {
				continue
			}
			words := wordsOf(name)
			i := slices.IndexFunc(words, func(word string) bool { return terms[word] })
			if i < 0 {
				continue
			}
			reason = folderNameClue + words[i] + "”"
		}
		if !b.current(loc, "") {
			skipped = true
			continue
		}
		hints = append(hints, GoalHint{loc, reason})
	}
	return hints, skipped
}

// Check the original identity of each selection without listing anything
// inside it. In particular, never enter an exclusion to validate it.
func (b Boundary) CurrentSelection(roots []Location) bool {
	ticket := Ticket{Excluded: b.Excluded}
	for _, root := range roots {
		if !ticket.Available(b, root) {
			return false
		}
	}
	for _, skip := range b.Excluded {
		if !slices.ContainsFunc(roots, func(root Location) bool {
			return root.Path != skip.Path && within(root.Path, skip.Path)
		}) {
			return false
		}
	}
	return true
}
