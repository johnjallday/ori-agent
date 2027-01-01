package homecategories

import (
	"errors"
	"path/filepath"
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/database"
)

func openStore(t *testing.T, path string) Store {
	t.Helper()
	db, err := database.Open(t.Context(), &database.Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return Store{DB: db.DB}
}

func load(t *testing.T, s Store) Document {
	t.Helper()
	d, err := s.Read(t.Context(), "one")
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func saved(t *testing.T, s Store, d Document) Document {
	t.Helper()
	if _, err := s.Save(t.Context(), "one", d); err != nil {
		t.Fatal(err)
	}
	return load(t, s)
}

func sample() Review {
	return Review{Roots: []string{"documents"}, Folders: []Folder{
		{"a", "/Documents/Albums", "Music"}, {"b", "/Documents/Songs", "Music"}, {"c", "/Documents/Releases", ""}, {"d", "/Documents/Photos", "Photos"},
	}}
}

func TestEditsUndoAndRescan(t *testing.T) {
	path := filepath.Join(t.TempDir(), "local.db")
	s := openStore(t, path)
	d := load(t, s)
	d.Scanned(sample())
	d = saved(t, s, d)
	edit := func(e Edit) {
		t.Helper()
		if err := d.Edit(e); err != nil {
			t.Fatal(e, err)
		}
		d = saved(t, s, d)
	}
	edit(Edit{Kind: "create", To: "Work"})
	edit(Edit{Kind: "assign", To: "Work", IDs: []string{"c"}})
	edit(Edit{Kind: "rename", From: "Work", To: "Shows"})
	edit(Edit{Kind: "merge", From: "Shows", To: "Music"})
	edit(Edit{Kind: "split", From: "Music", To: "Live", IDs: []string{"a", "b"}})
	if d.Review.Folders[0].Category != "Live" || d.Review.Folders[2].Category != "Music" {
		t.Fatal(d)
	}
	edit(Edit{Kind: "undo"})
	edit(Edit{Kind: "undo"})
	if d.Review.Folders[0].Category != "Music" || d.Review.Folders[2].Category != "Shows" || slices.Contains(d.Review.Categories, "Live") {
		t.Fatal(d)
	}
	edit(Edit{Kind: "assign", IDs: []string{"a"}})
	d.Scanned(Review{Warnings: []string{"unavailable"}})
	d = saved(t, s, d)
	if len(d.Review.Folders) > 0 || d.Review.CanUndo {
		t.Fatal(d)
	}
	if err := s.DB.Close(); err != nil {
		t.Fatal(err)
	}
	s = openStore(t, path)
	d = load(t, s)
	r := sample()
	r.Folders[2].Path = "/Documents/New releases"
	d.Scanned(r)
	if d.Review.Folders[0].Category != "" || d.Review.Folders[2].Category != "Shows" {
		t.Fatal(d)
	}
	r = sample()
	r.Folders[2].ID = "replacement"
	d.Scanned(r)
	if d.Review.Folders[2].Category != "" {
		t.Fatal("new folder inherited a correction")
	}
}

func TestHomeCategoriesAddFoldersTogetherAndUndo(t *testing.T) {
	s := openStore(t, filepath.Join(t.TempDir(), "local.db"))
	d := load(t, s)
	r := sample()
	r.Folders[1].Category = ""
	d.Scanned(r)
	d = saved(t, s, d)
	for _, ids := range [][]string{nil, {"b", "b"}, {"b", "missing"}} {
		if d.Edit(Edit{Kind: "assign", To: "Music", IDs: ids}) == nil || d.Review.Folders[1].Category != "" {
			t.Fatalf("invalid selection changed the review: %v", ids)
		}
	}
	if err := d.Edit(Edit{Kind: "assign", To: "Music", IDs: []string{"b", "c"}}); err != nil {
		t.Fatal(err)
	}
	d = saved(t, s, d)
	if d.Review.Folders[1].Category != "Music" || d.Review.Folders[2].Category != "Music" {
		t.Fatal(d.Review.Folders)
	}
	if err := d.Edit(Edit{Kind: "undo"}); err != nil {
		t.Fatal(err)
	}
	d = saved(t, s, d)
	if !slices.Equal(d.Review.Folders, r.Folders) || d.Review.CanUndo {
		t.Fatal(d.Review)
	}
}

func TestRejectStaleOrInventedEdits(t *testing.T) {
	s := openStore(t, filepath.Join(t.TempDir(), "local.db"))
	d := load(t, s)
	d.Scanned(sample())
	current := saved(t, s, d)
	for _, stale := range []Document{d, current} {
		if stale.Review.Revision != "" {
			current = saved(t, s, current)
		}
		if _, err := s.Save(t.Context(), "one", stale); !errors.Is(err, ErrChanged) {
			t.Fatal(err)
		}
	}
	for _, e := range []Edit{
		{Kind: "assign", To: "Music", IDs: []string{"unknown"}},
		{Kind: "create", To: "music"}, {Kind: "create", To: "Ungrouped"},
		{Kind: "split", From: "Music", To: "Jazz", IDs: []string{"a", "b"}},
		{Kind: "split", From: "Music", To: "Jazz", IDs: []string{"c"}},
		{Kind: "undo"}, {Kind: "merge", From: "Music", To: "Missing"},
	} {
		if current.Edit(e) == nil {
			t.Fatal(e)
		}
	}
	other, err := s.Read(t.Context(), "two")
	if err != nil || other.Review.Revision != "" {
		t.Fatal(other, err)
	}
}

func TestRescanUsesCustomCategorySpelling(t *testing.T) {
	d := Document{Review: Review{Revision: "one"}}
	if err := d.Edit(Edit{Kind: "create", To: "music"}); err != nil {
		t.Fatal(err)
	}
	d.Scanned(sample())
	if !slices.Equal(d.Review.Categories, []string{"Photos", "music"}) || d.Review.Folders[0].Category != "music" {
		t.Fatal(d.Review)
	}
}

func TestSharedLocationsRequireExactMembershipAndNeverReturnOnUndo(t *testing.T) {
	s := openStore(t, filepath.Join(t.TempDir(), "local.db"))
	d := load(t, s)
	d.Scanned(sample())
	d = saved(t, s, d)
	share := func() {
		t.Helper()
		if err := d.Share(Choices{Names: []string{"Music"}, IDs: []string{"a"}}); err != nil {
			t.Fatal(err)
		}
		d = saved(t, s, d)
	}
	facts := func(want ...string) {
		t.Helper()
		got, _, err := s.Memory(t.Context(), "one")
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(got, want) {
			t.Fatalf("facts %v, want %v", got, want)
		}
	}
	facts()
	for _, invalid := range []Choices{{Names: []string{"Unknown"}}, {IDs: []string{"a"}}, {Names: []string{"Music"}, IDs: []string{"d"}}} {
		if d.Share(invalid) == nil {
			t.Fatal(invalid)
		}
	}
	share()
	facts("Folder category: Music", "Saved location for Music: /Documents/Albums")
	changed := sample()
	changed.Folders[0].Path = "/Desktop/Albums"
	d.Scanned(changed)
	d = saved(t, s, d)
	facts("Folder category: Music")
	d.Scanned(sample())
	d = saved(t, s, d)
	facts("Folder category: Music")
	share()
	for _, e := range []Edit{{Kind: "assign", To: "Photos", IDs: []string{"a"}}, {Kind: "undo"}} {
		if err := d.Edit(e); err != nil {
			t.Fatal(err)
		}
		d = saved(t, s, d)
		facts("Folder category: Music")
	}
	share()
	for _, e := range []Edit{{Kind: "rename", From: "Music", To: "Sounds"}, {Kind: "undo"}} {
		if err := d.Edit(e); err != nil {
			t.Fatal(err)
		}
		d = saved(t, s, d)
		facts()
	}
	share()
	if _, err := s.DB.Exec("CREATE TRIGGER fail_update BEFORE UPDATE ON home_categories BEGIN SELECT RAISE(ABORT,'failed'); END"); err != nil {
		t.Fatal(err)
	}
	if err := d.Share(Choices{}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Save(t.Context(), "one", d); err == nil {
		t.Fatal("save should fail")
	}
	facts("Folder category: Music", "Saved location for Music: /Documents/Albums")
}
