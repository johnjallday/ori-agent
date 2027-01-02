package homecategories

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
)

func TestIdeaChoicesCompareBothRevisions(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "test.db")
	s := openStore(t, path)
	read := func(ctx context.Context, key string) IdeaChoices {
		t.Helper()
		c, err := s.ReadIdeas(ctx, key)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	before := read(ctx, "one")
	before.Saved["manage"] = "current"
	if err := s.SaveIdeas(ctx, "one", "", before); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveIdeas(ctx, "one", "", before); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	if load(t, s).Review.Revision != "" || len(read(ctx, "other").Saved) != 0 {
		t.Fatal("crossed boundary")
	}
	s = openStore(t, path)
	current := read(ctx, "one")
	if current.Saved["manage"] != "current" {
		t.Fatal(current)
	}
	d := load(t, s)
	d.Scanned(sample())
	d = saved(t, s, d)
	if err := s.SaveIdeas(ctx, "one", "", current); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	delete(current.Saved, "manage")
	current.Dismissed["manage"] = true
	if err := s.SaveIdeas(ctx, "one", d.Review.Revision, current); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveIdeas(ctx, "one", d.Review.Revision, current); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	if !read(ctx, "one").Dismissed["manage"] {
		t.Fatal("lost dismissal")
	}
}
