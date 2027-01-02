package homecategories

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTicketTraversalSharesOnlyApprovedListings(t *testing.T) {
	home := t.TempDir()
	for _, name := range []string{"Shared/Songs/take.rpp", "Shared/Songs/More/shot.jpg", "Shared/Songs/More/deep.rpp", "Shared/Side/private.jpg", "Shared/Tax/hidden.jpg", "Shared/Tax/hidden.rpp", "Shared/.git"} {
		writeClue(t, home, name, "private contents")
	}
	if err := os.Symlink(filepath.Join(home, "Shared/Tax"), filepath.Join(home, "Shared/alias")); err != nil {
		t.Fatal(err)
	}
	b := Boundary{Home: home, Scope: "one"}
	loc := func(path string) Location { return b.location(filepath.Join(home, path)) }
	root, skip, nested := loc("Shared"), loc("Shared/Tax"), loc("Shared/Songs")
	tickets := []Ticket{
		{ID: "music", Category: "Music", Depth: 1, Roots: []Location{root}, Excluded: []Location{skip}},
		{ID: "photos", Category: "Photography", Depth: 2, Roots: []Location{nested}},
		{ID: "generic", Category: "Art", Depth: 2, Roots: []Location{root}, Excluded: []Location{skip, loc("Shared/Side")}},
	}
	seen := map[string]int{}
	list := func(dir *os.Root) (*os.File, error) {
		seen[dir.Name()]++
		return openListing(dir)
	}
	got, err := b.inspectTickets(t.Context(), tickets, func(Ticket) error { return nil }, list)
	if err != nil {
		t.Fatal(err)
	}
	if len(seen) != 4 {
		t.Fatal(seen)
	}
	for _, name := range []string{"Shared", "Shared/Songs", "Shared/Side", "Shared/Songs/More"} {
		if seen[filepath.Join(home, name)] != 1 {
			t.Fatal("wrong number of listings", seen)
		}
	}
	for _, tt := range tickets {
		look := got[tt.ID]
		if len(look.Proofs) > 0 || strings.Contains(fmt.Sprint(look), "private contents") || strings.Contains(fmt.Sprint(look), "Tax") {
			t.Fatal(look)
		}
		if tt.ID == "generic" {
			if strings.Contains(fmt.Sprint(look), "Side") || look.Rows[0].Git != "pointer" {
				t.Fatal(look)
			}
			continue
		}
		if len(look.Matches()) != 1 {
			t.Fatal(tt.ID, look)
		}
		row := look.Rows[look.Matches()[0]]
		if tt.ID == "music" && (row.Location != nested || strings.Contains(fmt.Sprint(look), "jpg")) {
			t.Fatal(look)
		}
		if tt.ID == "photos" && (row.Location != loc("Shared/Songs/More") || strings.Contains(fmt.Sprint(look), "Side") || strings.Contains(fmt.Sprint(look), "rpp")) {
			t.Fatal(look)
		}
	}
}

func TestTicketChangedExclusionAndReplacedRootDoNotAffectOtherWork(t *testing.T) {
	home := t.TempDir()
	b := Boundary{Home: home, Scope: "one", Category: "Music"}
	for _, path := range []string{"Shared/Tax/secret.rpp", "Shared/song.rpp", "Second/test.rpp", "Safe/album.rpp"} {
		writeClue(t, home, path, "")
	}
	loc := func(path string) Location { return b.location(filepath.Join(home, path)) }
	safe := loc("Safe")
	ticket := Ticket{ID: "a", Category: b.Category, Depth: 3, Roots: []Location{loc("Shared"), loc("Second"), safe}, Excluded: []Location{loc("Shared/Tax")}}
	inspect := func() Look {
		got, err := b.InspectTickets(t.Context(), []Ticket{ticket}, func(Ticket) error { return nil })
		if err != nil {
			t.Fatal(err)
		}
		return got["a"]
	}
	before := inspect()
	for _, folder := range []string{"Shared/Tax", "Second"} {
		path := filepath.Join(home, folder)
		if err := os.Rename(path, path+"-moved"); err != nil {
			t.Fatal(err)
		}
		writeClue(t, home, folder+"/replacement.rpp", "")
	}
	after := inspect()
	if len(after.Rows) != 1 || after.Rows[0].Location != safe {
		t.Fatal(after)
	}
	d := Document{Dismissals: map[string]map[string]bool{"Music": {safe.ID: true}}}
	if d.PublishTicket(t.Context(), b, ticket, before) == "" {
		t.Fatal("lost unrelated root")
	}
	look := d.VisibleLook("Music")
	if len(look.Roots) != 1 || look.Roots[0] != safe || len(look.Rows) != 0 || look.Omitted == 0 || strings.Contains(fmt.Sprint(look), "Shared") {
		t.Fatal(look)
	}
}

func TestTicketCancelDropsWorkBeforeNextListing(t *testing.T) {
	b := Boundary{Home: t.TempDir(), Scope: "one"}
	writeClue(t, b.Home, "Shared/Other/song.rpp", "")
	ticket := Ticket{ID: "a", Category: "Music", Depth: 3, Roots: []Location{b.location(filepath.Join(b.Home, "Shared"))}}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	count := 0
	got, err := b.inspectTickets(ctx, []Ticket{ticket}, func(Ticket) error { return nil }, func(dir *os.Root) (*os.File, error) {
		count++
		cancel()
		return openListing(dir)
	})
	if !errors.Is(err, context.Canceled) || got != nil || count != 1 {
		t.Fatal(count, got, err)
	}
}

func TestTicketParentExclusionSupersedesStaleChild(t *testing.T) {
	b := Boundary{Home: t.TempDir(), Scope: "one", Category: "Music"}
	writeClue(t, b.Home, "Shared/Tax/2025/secret.rpp", "")
	loc := func(path string) Location { return b.location(filepath.Join(b.Home, path)) }
	child, parent, root := loc("Shared/Tax/2025"), loc("Shared/Tax"), loc("Shared")
	b.Excluded = []Location{child, parent}
	if err := os.Rename(child.Path, child.Path+"-gone"); err != nil {
		t.Fatal(err)
	}
	d := Document{Review: Review{Categories: []string{"Music"}}, Created: []string{"Music"}}
	if err := d.Queue(b, "assistant", []Location{root}, 3); err != nil {
		t.Fatal(err)
	}
	ticket := d.Away[b.Category]
	if len(ticket.Excluded) != 1 || ticket.Excluded[0] != parent || !ticket.Available(b, root) {
		t.Fatal(ticket)
	}
}

func TestTicketRevocationDuringListingStopsOnlyThisTicket(t *testing.T) {
	b := Boundary{Home: t.TempDir(), Scope: "one"}
	for _, path := range []string{"Shared/More/secret.rpp", "Second/secret.rpp", "Safe/shot.jpg"} {
		writeClue(t, b.Home, path, "")
	}
	loc := func(path string) Location { return b.location(filepath.Join(b.Home, path)) }
	tickets := []Ticket{
		{ID: "a", Category: "Music", Roots: []Location{loc("Shared"), loc("Second")}, Depth: 3},
		{ID: "b", Category: "Photography", Roots: []Location{loc("Safe")}, Depth: 3},
	}
	var opened []string
	got, err := b.inspectTickets(t.Context(), tickets, func(ticket Ticket) error {
		if ticket.ID == "a" && len(opened) > 0 {
			return ErrChanged
		}
		return nil
	}, func(dir *os.Root) (*os.File, error) {
		opened = append(opened, filepath.Base(dir.Name()))
		return openListing(dir)
	})
	if err != nil || fmt.Sprint(opened) != "[Shared Safe]" || len(got) != 1 || len(got["b"].Rows) != 1 {
		t.Fatal(opened, got, err)
	}
}

func TestTicketOverlapContinuesShortListingWithIndependentBudget(t *testing.T) {
	home := t.TempDir()
	for _, name := range []string{"a.rpp", "b.rpp", "c.rpp"} {
		writeClue(t, home, name, "")
	}
	dir, err := os.OpenRoot(home)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = dir.Close() }()
	count := 0
	cache := sharedListings{pages: map[string]*directoryPage{}, open: func(root *os.Root) (*os.File, error) {
		count++
		return openListing(root)
	}}
	loc := Location{ID: "shared", Path: home}
	for _, limit := range []int{1, 3, 1} {
		got, more, err := cache.read(t.Context(), loc, dir, limit, 100)
		if err != nil || len(got) != limit || more != (limit < 3) || count != 1 {
			t.Fatal(limit, got, more, count, err)
		}
	}
	if _, _, err := cache.read(t.Context(), loc, dir, 3, 101); !errors.Is(err, ErrChanged) || count != 1 {
		t.Fatal("reused a stale listing", count, err)
	}
	if cache.pages[loc.ID].file != nil {
		t.Fatal("cursor still open")
	}
}
