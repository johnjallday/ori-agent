package homecategories

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLookCorrectionsSurviveRestartEditsAndRacingRefresh(t *testing.T) {
	ctx := t.Context()
	db := filepath.Join(t.TempDir(), "test.db")
	s := openStore(t, db)
	d := load(t, s)
	d.Scanned(sample())
	d = saved(t, s, d)
	b := Boundary{Home: t.TempDir(), Category: "Music", Scope: "one"}
	path := writeClue(t, b.Home, "Songs/Private/take.rpp", "")
	root := b.location(filepath.Join(b.Home, "Songs"))
	inspect := func(doc *Document) {
		l, err := b.Inspect(ctx, []Location{root})
		if err != nil {
			t.Fatal(err)
		}
		doc.RememberLook(b, l)
		doc.Recheck(ctx, b)
	}
	inspect(&d)
	d = saved(t, s, d)
	stale := load(t, s)
	if err := d.Dismiss("Music", b.location(filepath.Dir(path)).ID); err != nil {
		t.Fatal(err)
	}
	d.Recheck(ctx, b)
	d = saved(t, s, d)
	if _, err := s.Save(ctx, "one", stale); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	d = load(t, openStore(t, db))
	inspect(&d)
	if len(d.VisibleLook("Music").Rows) != 1 {
		t.Fatal(d)
	}
	facts, _, err := s.Memory(ctx, "one")
	if err != nil || len(facts) > 0 || strings.Contains(fmt.Sprint(d.Refinement(), d.MatchOptions()), "Private") {
		t.Fatal(facts, err)
	}
	for _, edit := range []Edit{{Kind: "rename", From: "Music", To: "Tunes"}, {Kind: "undo"}} {
		if err := d.Edit(edit); err != nil {
			t.Fatal(err)
		}
		d = saved(t, s, d)
		if edit.Kind == "rename" {
			b.Category = "Tunes"
			inspect(&d)
			if len(d.VisibleLook("Tunes").Rows) != 1 {
				t.Fatal("rename lost dismissal")
			}
			b.Category = "Music"
		}
		if d.VisibleLook("Music") != nil {
			t.Fatal("Undo restored an observation")
		}
	}
	inspect(&d)
	if len(d.VisibleLook("Music").Rows) != 1 {
		t.Fatal("Undo lost dismissal")
	}
	b.Category = "Photos"
	inspect(&d)
	if len(d.VisibleLook("Photos").Rows) != 2 || len(d.VisibleLook("Music").Rows) != 1 {
		t.Fatal("category crossed")
	}
	b.Protected = []string{root.Path}
	if !d.Recheck(ctx, b) || len(d.VisibleLook("Photos").Rows) != 0 {
		t.Fatal("revoked folder visible")
	}
}

func TestLookReopenDropsStaleLinkAndReplacedChildWithoutRescanning(t *testing.T) {
	b := Boundary{Home: t.TempDir(), Scope: "scope", Category: "Software", CheckGit: true}
	checkout := writeClue(t, b.Home, "Projects/child/.git", "gitdir: ../main/.git/worktrees/child")
	admin := "Projects/main/.git/worktrees/child/"
	writeClue(t, b.Home, admin+"commondir", "../..")
	writeClue(t, b.Home, admin+"gitdir", checkout)
	root := b.location(filepath.Join(b.Home, "Projects"))
	l, err := b.Inspect(t.Context(), []Location{root})
	if err != nil {
		t.Fatal(err)
	}
	var d Document
	d.RememberLook(b, l)
	if d.Recheck(t.Context(), b) || d.VisibleLook("Software").Rows[1].Main == "" {
		t.Fatal("expected verified checkout")
	}
	writeClue(t, b.Home, admin+"gitdir", "wrong")
	writeClue(t, b.Home, "Projects/new/unseen.go", "")
	if !d.Recheck(t.Context(), b) || d.VisibleLook("Software").Rows[1].Main != "" || len(d.VisibleLook("Software").Rows) != 3 {
		t.Fatal("stale link or new scan")
	}
	main := filepath.Join(b.Home, "Projects/main")
	if err := os.Rename(main, main+"-old"); err != nil {
		t.Fatal(err)
	}
	writeClue(t, b.Home, "Projects/main/package.json", "")
	if !d.Recheck(t.Context(), b) || len(d.VisibleLook("Software").Rows) != 2 {
		t.Fatal(d)
	}
}

func TestLookUnrelatedDiscoveryRetainsSnapshotAndAllDismissedIsNotInaccessible(t *testing.T) {
	s := openStore(t, filepath.Join(t.TempDir(), "test.db"))
	d := load(t, s)
	d.Scanned(Review{Roots: []string{"documents"}})
	d = saved(t, s, d)
	if err := d.AddCategories([]string{"Software"}); err != nil {
		t.Fatal(err)
	}
	b := Boundary{Home: t.TempDir(), Scope: "one", Category: "Software"}
	file := writeClue(t, b.Home, "Projects/go.mod", "")
	writeClue(t, b.Home, "Projects/node_modules/pkg/package.json", "")
	loc := b.location(filepath.Dir(file))
	scan, err := b.Inspect(t.Context(), []Location{loc})
	if err != nil {
		t.Fatal(err)
	}
	d.RememberLook(b, scan)
	d = saved(t, s, d)
	d.Discover(Review{Roots: []string{"documents"}, Folders: []Folder{{"new", "/Documents/Other", ""}}})
	d = saved(t, s, d)
	if old := d.VisibleLook("Software"); old == nil || len(old.Rows) != 1 {
		t.Fatal("unrelated discovery erased look")
	}
	if err := d.Dismiss("Software", loc.ID); err != nil {
		t.Fatal(err)
	}
	d.Recheck(t.Context(), b)
	got := d.VisibleLook("Software")
	if got.Reviewed != 1 || len(got.Rows) != 0 || got.Omitted == 0 {
		t.Fatal(got)
	}
}
