package homecategories

import (
	"slices"
	"strings"
)

// Discover preserves explicit corrections within the selected locations.
// Only the local grouping option applies the scanner's inferred assignments.
func (d *Document) Discover(r Review) {
	for i := range r.Folders {
		r.Folders[i].Category = ""
	}
	d.Scanned(r)
}

// An idea has no folder identifiers or membership. Reject a matching reply
// during discovery even if its category happens to look sensible.
type Idea struct {
	Category string `json:"category"`
	Reason   string `json:"reason"`
}

func ParseIdeas(reply string) ([]Idea, error) {
	var answer struct {
		Categories []Idea `json:"categories"`
	}
	if decodeReply(reply, 24<<10, &answer) != nil || answer.Categories == nil || len(answer.Categories) > 12 {
		return nil, errReply
	}
	for i, idea := range answer.Categories {
		name, ok := categoryLabel(nil, strings.TrimSpace(idea.Category))
		if !ok || !plainLabel(idea.Reason, 160) {
			return nil, errReply
		}
		answer.Categories[i].Category = name
	}
	return answer.Categories, nil
}

// AddCategories is one reversible local edit, even for a multi-request
// discovery. Validate the whole list before changing any saved label.
func (d *Document) AddCategories(labels []string) error {
	r := &d.Review
	if len(labels) == 0 || len(labels) > 30 {
		return ErrEdit
	}
	names := slices.Clone(r.Categories)
	for _, label := range labels {
		name, ok := categoryLabel(names, strings.TrimSpace(label))
		if !ok || slices.Contains(names, name) {
			return ErrEdit
		}
		names = append(names, name)
	}
	// A person can start with labels alone. Keep the same non-nil lists
	// the Categories sheet expects from a survey, including after Undo.
	if r.Revision == "" {
		r.Roots, r.Folders, r.Categories = []string{}, []Folder{}, []string{}
	}
	d.recordUndo(undoEdit{Categories: r.Categories, Created: slices.Clone(d.Created), LastRefinementSize: r.LastRefinementSize})
	d.Created = append(d.Created, names[len(r.Categories):]...)
	slices.Sort(names)
	r.Categories = names
	return nil
}
