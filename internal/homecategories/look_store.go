package homecategories

import (
	"context"
	"crypto/rand"
	"path/filepath"
	"slices"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

// These fields are private to Document, outside the review, sharing,
// refinement, and grouping Undo. No read permissions are persisted.
type SavedLook struct {
	Epoch    string `json:",omitempty"`
	Snapshot Look
	Members  []Folder
	Excluded []Location
}

func (r Review) members(name string) []Folder {
	var members []Folder
	for _, f := range r.Folders {
		if f.Category == name {
			members = append(members, f)
		}
	}
	return members
}

// A membership change invalidates a look. Undo cannot bring it back.
// A dismissal follows that directory generation across refreshes.
func (d *Document) reconcileLooks() {
	for name, saved := range d.Looks {
		if !slices.Contains(d.Review.Categories, name) || !slices.Equal(saved.Members, d.Review.members(name)) {
			delete(d.Looks, name)
		}
	}
}

// A running review must not publish over a more recent foreground choice.
// Pending tickets keep their independent scope until withdrawal or activation.
func (d *Document) supersedeRun(name string) {
	if d.Away[name].Run != "" {
		delete(d.Away, name)
	}
}

func (d *Document) ForgetLook(name string) {
	d.supersedeRun(name)
	delete(d.Looks, name)
}

func (d *Document) RememberLook(b Boundary, l Look) {
	d.supersedeRun(b.Category)
	if d.Looks == nil {
		d.Looks = make(map[string]SavedLook)
	}
	d.Looks[b.Category] = SavedLook{Epoch: rand.Text(), Snapshot: l, Members: d.Review.members(b.Category), Excluded: b.Excluded}
}

func (d *Document) Dismiss(name, id string) error {
	saved, ok := d.Looks[name]
	if !ok || id == "" || !slices.ContainsFunc(saved.Snapshot.Rows, func(row Finding) bool { return row.ID == id }) {
		return ErrEdit
	}
	d.supersedeRun(name)
	if d.Dismissals == nil {
		d.Dismissals = make(map[string]map[string]bool)
	}
	if d.Dismissals[name] == nil {
		d.Dismissals[name] = make(map[string]bool)
	}
	d.Dismissals[name][id] = true
	return nil
}

// Opening a directory for reading checks local permissions without enumerating
// any entries. A changed marker cannot keep its old checkout association.
func (b Boundary) current(loc Location, git string) bool {
	dir, err := b.open(loc)
	if err != nil {
		return false
	}
	defer func() { _ = dir.Close() }()
	f, err := dir.Open(".")
	if err != nil {
		return false
	}
	_ = f.Close()
	if git == "" {
		return true
	}
	info, err := dir.Lstat(".git")
	return err == nil && !folderdigest.IsCloudEntry(info) && (git == "directory" && info.IsDir() || git == "pointer" && info.Mode().IsRegular())
}

// Recheck never runs a new scan. Discard descendants of a revoked root or
// intermediate directory, even if a child kept the very same inode. The caller
// commits any removals using the revision that produced this snapshot.
func (d *Document) Recheck(ctx context.Context, b Boundary) bool {
	saved, ok := d.Looks[b.Category]
	if !ok {
		return false
	}
	b.Excluded = saved.Excluded
	l := &saved.Snapshot
	allowed := map[string]bool{}
	removed := false
	roots := slices.DeleteFunc(l.Roots, func(root Location) bool {
		if ctx.Err() != nil || !b.current(root, "") || (l.Stamps != nil && !(Ticket{Excluded: saved.Excluded}).Available(b, root)) {
			removed = true
			return true
		}
		allowed[root.Path] = true
		return false
	})
	l.Roots = roots
	kept := make([]Finding, 0, len(l.Rows))
	mains := map[string]Location{}
	hidden := d.Dismissals[b.Category]
	changed := false
	for _, row := range l.Rows {
		if ctx.Err() != nil {
			return false
		}
		if (!allowed[row.Path] && !allowed[filepath.Dir(row.Path)]) || !b.current(row.Location, row.Git) {
			removed = true
			continue
		}
		allowed[row.Path] = true
		if stamp, ok := l.Stamps[row.ID]; ok {
			info, err := b.CurrentInfo(row.Location)
			if err != nil || info.ModTime().UnixNano() != stamp {
				// A changed listing no longer supports its types or counts.
				// Keep the identity for unaffected children. A software idea
				// may still have a separately verifiable, previously seen
				// marker. Replay that fixed name without listing the folder.
				removed = true
				current := Finding{Location: row.Location}
				delete(l.Stamps, row.ID)
				if err == nil && categoryKind(b.Category) == "software" {
					if marker, found := b.projectMarker(row); found {
						current.Git = row.Git
						current.Reasons = []string{marker.Label + " (" + marker.Name + ")"}
						l.Stamps[row.ID] = info.ModTime().UnixNano()
					}
				}
				row = current
			}
		}
		if hidden[row.ID] {
			// Keep the folder in the internal chain for checking its children,
			// without retaining evidence or a possible workspace match.
			if row.Git != "" || len(row.Reasons) != 0 || row.Main != "" {
				changed = true
				row = Finding{Location: row.Location}
			}
		} else if row.Git == "directory" {
			mains[row.ID] = row.Location
		}
		kept = append(kept, row)
	}
	for i, row := range kept {
		if row.Main == "" {
			continue
		}
		main, ok := mains[row.Main]
		if !ok || !b.currentLink(row.Location, main, l.Proofs[row.ID]) {
			kept[i].Main = ""
			changed = true
		}
	}
	for id := range l.Proofs {
		if !slices.ContainsFunc(kept, func(r Finding) bool { return r.ID == id && r.Main != "" }) {
			delete(l.Proofs, id)
		}
	}
	l.Rows = kept
	if removed {
		l.Gaps = []string{"Some folders changed or are no longer available. Choose folders to check again."}
		l.Omitted = 1
		// Omission descriptions and exclusions may name revoked paths.
		saved.Excluded = slices.DeleteFunc(saved.Excluded, func(skip Location) bool {
			return !slices.ContainsFunc(roots, func(root Location) bool { return within(root.Path, skip.Path) })
		})
	}
	d.Looks[b.Category] = saved
	return changed || removed
}

func within(root, path string) bool {
	rel, err := filepath.Rel(root, path)
	return err == nil && filepath.IsLocal(rel)
}

// VisibleLook is also used to re-check navigation immediately before a visit.
func (d Document) VisibleLook(name string) *Look {
	saved, ok := d.Looks[name]
	if !ok {
		return nil
	}
	l := saved.Snapshot
	l.Reviewed = len(l.Rows)
	l.Rows = make([]Finding, 0, len(saved.Snapshot.Rows))
	for _, row := range saved.Snapshot.Rows {
		if !d.Dismissals[name][row.ID] {
			l.Rows = append(l.Rows, row)
		}
	}
	l.Proofs = nil
	l.Stamps = nil
	return &l
}

// Renaming changes the label, not the person's corrections. Union on undo
// as well so corrections made under the new spelling survive the reversal.
func (d *Document) carryDismissals(from, to string) {
	if from == "" || to == "" || len(d.Dismissals[from]) == 0 {
		return
	}
	if d.Dismissals[to] == nil {
		d.Dismissals[to] = make(map[string]bool)
	}
	for id := range d.Dismissals[from] {
		d.Dismissals[to][id] = true
	}
}
