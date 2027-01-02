package homecategories

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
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
	// A child selected before its parent was excluded is redundant.
	// Drop it without probing anything below the parent.
	b.Excluded = slices.DeleteFunc(slices.Clone(b.Excluded), func(skip Location) bool {
		return slices.ContainsFunc(b.Excluded, func(other Location) bool { return folderpath.IsAncestor(other.Path, skip.Path) })
	})
	for _, skip := range b.Excluded {
		if !slices.ContainsFunc(roots, func(root Location) bool { return root.Path != skip.Path && within(root.Path, skip.Path) }) ||
			!b.sameExclusion(skip) {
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
	for _, skip := range t.Excluded {
		if within(root.Path, skip.Path) && !b.sameExclusion(skip) {
			return false
		}
	}
	return true
}

// Check an exclusion from its parent. Even revalidation must not open
// the excluded tree or enumerate any of its children.
func (b Boundary) sameExclusion(skip Location) bool {
	if skip.ID == "" || !b.allowed(skip.Path) {
		return false
	}
	parent, err := b.open(b.location(filepath.Dir(skip.Path)))
	if err != nil {
		return false
	}
	defer func() { _ = parent.Close() }()
	info, err := parent.Lstat(filepath.Base(skip.Path))
	return err == nil && info.IsDir() && !folderdigest.IsCloudEntry(info) && b.location(skip.Path) == skip
}

type directoryPage struct {
	stamp   int64
	entries []os.DirEntry
	file    *os.File
	err     error
}

func (p *directoryPage) close() {
	if p.file != nil {
		_ = p.file.Close()
		p.file = nil
	}
}

// Only an unfinished listing holds a cursor. A later ticket may have more
// budget than the first, so continue that same listing without fetching
// entries beyond the current ticket's allowance (plus the usual sentinel).
type sharedListings struct {
	pages map[string]*directoryPage
	open  func(*os.Root) (*os.File, error)
}

func (c *sharedListings) read(ctx context.Context, loc Location, dir *os.Root, limit int, stamp int64) ([]os.DirEntry, bool, error) {
	if c == nil {
		return listing(dir, limit)
	}
	page := c.pages[loc.ID]
	if page == nil {
		page = &directoryPage{stamp: stamp}
		c.pages[loc.ID] = page
		page.file, page.err = c.open(dir)
	} else if stamp != page.stamp {
		// Do not present an old listing as evidence of a newer directory.
		page.close()
		page.err = ErrChanged
	}
	if err := ctx.Err(); err != nil {
		return nil, false, err
	}
	if page.file != nil && len(page.entries) <= limit {
		entries, err := page.file.ReadDir(limit + 1 - len(page.entries))
		page.entries = append(page.entries, entries...)
		if err != nil && !errors.Is(err, io.EOF) {
			page.err = err
		}
		if err != nil || len(page.entries) <= limit || limit == maxEntries {
			page.close()
		}
	}
	entries := slices.Clone(page.entries[:min(limit, len(page.entries))])
	slices.SortFunc(entries, func(a, b os.DirEntry) int { return strings.Compare(a.Name(), b.Name()) })
	return entries, len(page.entries) > limit, page.err
}

func openListing(dir *os.Root) (*os.File, error) { return dir.Open(".") }

// InspectTickets shares listings only for this batch. A category edit can
// revoke an individual ticket (ErrChanged). Other errors stop the attempt.
func (b Boundary) InspectTickets(ctx context.Context, tickets []Ticket, check func(Ticket) error) (map[string]Look, error) {
	return b.inspectTickets(ctx, tickets, check, openListing)
}

func (b Boundary) inspectTickets(ctx context.Context, tickets []Ticket, check func(Ticket) error, open func(*os.Root) (*os.File, error)) (map[string]Look, error) {
	cache := &sharedListings{pages: map[string]*directoryPage{}, open: open}
	defer func() {
		for _, p := range cache.pages {
			p.close()
		}
	}()
	results := make(map[string]Look, len(tickets))
	for _, t := range tickets {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if err := check(t); err == ErrChanged {
			continue // revoked only this ticket
		} else if err != nil {
			return nil, err
		}
		look, err := t.inspect(ctx, b, cache, func() error { return check(t) })
		if err == ErrChanged {
			continue
		}
		if err != nil {
			return nil, err
		}
		results[t.ID] = look
	}
	return results, nil
}

func (t Ticket) inspect(ctx context.Context, b Boundary, cache *sharedListings, check func() error) (Look, error) {
	b.Category, b.Excluded, b.CheckGit = t.Category, t.Excluded, false
	w := walk{Boundary: b, remaining: maxEntries, deadline: time.Now().Add(folderdigest.SurveyLimit), depthLimit: t.Depth, shared: cache, check: check}
	for _, root := range t.Roots {
		if err := ctx.Err(); err != nil {
			return Look{}, err
		}
		if !w.active() {
			return Look{}, w.stopped
		}
		if !t.Available(b, root) {
			w.gap(root.Path, "A chosen folder changed or is unavailable")
			continue
		}
		w.Roots = append(w.Roots, root)
		w.visit(ctx, root, 0, nil)
		if w.stopped != nil {
			return Look{}, w.stopped
		}
	}
	return w.Look, ctx.Err()
}

// Revalidate against current policy and apply existing corrections without
// touching the previous look when every selected location has been lost.
func (d *Document) PublishTicket(ctx context.Context, b Boundary, t Ticket, look Look) string {
	b.Category, b.Excluded, b.CheckGit = t.Category, t.Excluded, false
	original := len(look.Roots)
	look.Roots = slices.DeleteFunc(look.Roots, func(root Location) bool {
		return !t.Available(b, root) || !slices.ContainsFunc(look.Rows, func(r Finding) bool { return r.Location == root })
	})
	if len(look.Roots) == 0 {
		return ""
	}
	if original != len(look.Roots) || len(look.Roots) != len(t.Roots) {
		look.Gaps = []string{"Some folders changed or are no longer available. Choose folders to check again."}
		look.Omitted = max(1, look.Omitted)
	}
	b.Excluded = slices.DeleteFunc(slices.Clone(t.Excluded), func(skip Location) bool {
		return !slices.ContainsFunc(look.Roots, func(root Location) bool { return within(root.Path, skip.Path) })
	})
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
