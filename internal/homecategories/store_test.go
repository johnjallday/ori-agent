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
