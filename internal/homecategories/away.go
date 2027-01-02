package homecategories

import (
	"context"
	"crypto/rand"
	"slices"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/folderpath"
)

// Ticket is local authority, never a browser input. Run distinguishes a
// pending choice from a claim, which can only finish in the named session.
type Ticket struct {
	ID, Binding, Run string
	Category         string
	Depth            int
	Roots, Excluded  []Location
	Members          []Folder
}

type TicketView struct {
	ID       string   `json:"id"`
	Category string   `json:"category"`
	Depth    int      `json:"depth"`
	Roots    []string `json:"roots"`
	Excluded []string `json:"excluded,omitempty"`
}

func (t Ticket) View() TicketView {
	v := TicketView{ID: t.ID, Category: t.Category, Depth: t.Depth}
	for _, r := range t.Roots {
		v.Roots = append(v.Roots, r.Path)
	}
	for _, r := range t.Excluded {
		v.Excluded = append(v.Excluded, r.Path)
	}
	return v
}

func (d Document) Pending(binding string) []TicketView {
	var views []TicketView
	for _, name := range d.Review.Categories {
		if ticket, ok := d.Away[name]; ok && ticket.Binding == binding && ticket.Run == "" {
			views = append(views, ticket.View())
		}
	}
	return views
}

func (d *Document) reconcileTickets() {
	for name, t := range d.Away {
		if !d.Confirmed(name) || !slices.Equal(t.Members, d.Review.members(name)) {
			delete(d.Away, name)
		}
	}
}

func (d *Document) Withdraw(binding, name, id string) error {
	t, ok := d.Away[name]
	if !ok || t.Run != "" || t.ID != id || t.Binding != binding {
		return ErrChanged
	}
	delete(d.Away, name)
	return nil
}

// Queue checks identities and directory access without listing any contents.
// Each exclusion must be strictly beneath one of this ticket's roots.
func (d *Document) Queue(b Boundary, binding string, roots []Location, depth int) error {
	if binding == "" || b.Scope == "" || !d.Confirmed(b.Category) || depth < 0 || depth > maxDepth ||
		len(roots) == 0 || len(roots) > MaxPicks || len(b.Excluded) > maxLookFolders || b.CheckGit {
		return ErrEdit
	}
	if old, ok := d.Away[b.Category]; ok && (old.Run != "" || old.Binding == binding) {
		return ErrChanged
	}
	if len(d.Away) >= 30 {
		return ErrEdit
	}
	for i, root := range roots {
		if !b.allowed(root.Path) || !b.current(root, "") {
			return ErrChanged
		}
		for _, prior := range roots[:i] {
			if prior.ID == root.ID || folderpath.RootsOverlap(prior.Path, root.Path) {
				return ErrEdit
			}
		}
	}
	picker := b
	picker.Excluded = nil
	for _, skip := range b.Excluded {
		if !slices.ContainsFunc(roots, func(root Location) bool { return root.Path != skip.Path && within(root.Path, skip.Path) }) ||
			!picker.current(skip, "") {
			return ErrChanged
		}
	}
	if d.Away == nil {
		d.Away = map[string]Ticket{}
	}
	d.Away[b.Category] = Ticket{ID: rand.Text(), Binding: binding, Category: b.Category, Depth: depth, Roots: slices.Clone(roots), Excluded: slices.Clone(b.Excluded), Members: d.Review.members(b.Category)}
	return nil
}

// A moved exclusion may now be reachable by a different name. Never
// substitute its replacement or silently drop it from the approved scope.
func (t Ticket) Available(b Boundary, root Location) bool {
	b.Excluded = t.Excluded
	if !b.allowed(root.Path) || !b.current(root, "") {
		return false
	}
	b.Excluded = nil
	for _, skip := range t.Excluded {
		if within(root.Path, skip.Path) && !b.current(skip, "") {
			return false
		}
	}
	return true
}

func (t Ticket) Inspect(ctx context.Context, b Boundary) (Look, error) {
	b.Category, b.Excluded, b.CheckGit = t.Category, t.Excluded, false
	w := walk{Boundary: b, remaining: maxEntries, deadline: time.Now().Add(folderdigest.SurveyLimit), depthLimit: t.Depth}
	for _, root := range t.Roots {
		if err := ctx.Err(); err != nil {
			return Look{}, err
		}
		if !t.Available(b, root) {
			w.gap("", "A chosen folder changed or is unavailable")
			continue
		}
		w.Roots = append(w.Roots, root)
		w.visit(ctx, root, 0)
	}
	return w.Look, ctx.Err()
}

// Revalidate against current policy and apply existing corrections without
// touching the previous look when every selected location has been lost.
func (d *Document) PublishTicket(ctx context.Context, b Boundary, t Ticket, look Look) string {
	b.Category, b.Excluded, b.CheckGit = t.Category, t.Excluded, false
	look.Roots = slices.DeleteFunc(look.Roots, func(root Location) bool {
		return !t.Available(b, root) || !slices.ContainsFunc(look.Rows, func(r Finding) bool { return r.Location == root })
	})
	if len(look.Roots) == 0 {
		return ""
	}
	temp := Document{Review: d.Review, Dismissals: d.Dismissals}
	temp.RememberLook(b, look)
	temp.Recheck(ctx, b)
	saved := temp.Looks[b.Category]
	if len(saved.Snapshot.Rows) == 0 || ctx.Err() != nil {
		return ""
	}
	if d.Looks == nil {
		d.Looks = map[string]SavedLook{}
	}
	d.Looks[b.Category] = saved
	return saved.Epoch
}
