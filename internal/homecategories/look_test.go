package homecategories

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestLookLimitsAndExclusions(t *testing.T) {
	home := t.TempDir()
	b := Boundary{Home: home, Scope: "scope"}
	dir := func(rel string) Location {
		p := filepath.Join(home, rel)
		if err := os.MkdirAll(p, 0750); err != nil {
			t.Fatal(err)
		}
		return b.location(p)
	}
	root := dir("Projects")
	private := dir("Projects/Private")
	dir("Projects/Private/secret")
	dir("Projects/a/b/c/too-deep")
	if err := os.Rename(private.Path, filepath.Join(root.Path, "Moved")); err != nil {
		t.Fatal(err)
	}
	dir("Projects/Private/replaced")
	b.Excluded = []Location{private}
	got, err := b.Inspect(t.Context(), []Location{root})
	if err != nil || len(got.Rows) != 4 || got.Omitted != 3 {
		t.Fatal(got, err)
	}
	cancelled, stop := context.WithCancel(t.Context())
	stop()
	if _, err := b.Inspect(cancelled, []Location{root}); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	b.Protected = []string{filepath.Join(root.Path, "a")}
	if _, err := b.Inspect(t.Context(), []Location{root}); !errors.Is(err, ErrEdit) {
		t.Fatal(err)
	}
}

func TestLookRejectsReplacedAncestorAndScope(t *testing.T) {
	home := t.TempDir()
	b := Boundary{Home: home, Scope: "one"}
	parent := filepath.Join(home, "Work")
	if err := os.MkdirAll(filepath.Join(parent, "Empty"), 0750); err != nil {
		t.Fatal(err)
	}
	chosen := b.location(filepath.Join(parent, "Empty"))
	if got, err := b.Inspect(t.Context(), []Location{chosen}); err != nil || len(got.Rows) != 1 || got.Omitted != 0 {
		t.Fatal(got, err)
	}
	b.Scope = "two"
	if got, _ := b.Inspect(t.Context(), []Location{chosen}); len(got.Rows) != 0 {
		t.Fatal(got)
	}
	b.Scope = "one"
	if err := os.Rename(parent, parent+"-moved"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(parent+"-moved", parent); err != nil {
		t.Fatal(err)
	}
	if got, _ := b.Inspect(t.Context(), []Location{chosen}); len(got.Rows) != 0 || got.Omitted != 1 {
		t.Fatal(got)
	}
}
