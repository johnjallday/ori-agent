package homecategories

import (
	"context"
	"slices"
)

// Choices can refer only to labels and opaque ids from this revision.
// A folder's path always comes from the local survey.
type Choices struct {
	Names []string `json:"names"`
	IDs   []string `json:"ids"`
}

type Sharing struct {
	Names     []string `json:"names,omitempty"`
	Locations []Folder `json:"locations,omitempty"`
}

func (d *Document) Share(c Choices) error {
	r := &d.Review
	if r.Revision == "" {
		return ErrEdit
	}
	var next Sharing
	for _, name := range c.Names {
		if !slices.Contains(r.Categories, name) || slices.Contains(next.Names, name) {
			return ErrEdit
		}
		next.Names = append(next.Names, name)
	}
	ids := make(map[string]bool, len(c.IDs))
	for _, id := range c.IDs {
		ids[id] = true
	}
	for _, f := range r.Folders {
		if ids[f.ID] && slices.Contains(next.Names, f.Category) {
			next.Locations = append(next.Locations, f)
		}
	}
	if len(next.Locations) != len(c.IDs) {
		return ErrEdit
	}
	r.Shared = next
	return nil
}

// Reconcile on every write, including Undo. A snapshot that no longer
// agrees in full disappears and cannot come back through another edit.
func (r Review) currentSharing() Sharing {
	var kept Sharing
	for _, name := range r.Shared.Names {
		if name != "" && slices.Contains(r.Categories, name) {
			kept.Names = append(kept.Names, name)
		}
	}
	current := make(map[Folder]bool, len(r.Shared.Locations))
	for _, f := range r.Shared.Locations {
		current[f] = true
	}
	for _, f := range r.Folders {
		if current[f] && slices.Contains(kept.Names, f.Category) {
			kept.Locations = append(kept.Locations, f)
		}
	}
	return kept
}

// Memory projects only reviewed facts, never the private index. This is a
// snapshot from the last explicit scan, not a license to access the disk.
func (s Store) Memory(ctx context.Context, scope string) ([]string, string, error) {
	d, err := s.Read(ctx, scope)
	if err != nil {
		return nil, "", err
	}
	shared := d.Review.currentSharing()
	var facts []string
	for _, name := range shared.Names {
		facts = append(facts, "Folder category: "+name)
	}
	for _, f := range shared.Locations {
		facts = append(facts, "Saved location for "+f.Category+": "+f.Path)
	}
	return facts, d.Review.Revision, nil
}
