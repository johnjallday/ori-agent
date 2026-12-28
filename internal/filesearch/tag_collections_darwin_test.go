package filesearch

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

type collectionFixture struct {
	*fixture
	scope TagScope
	view  CollectionView
}

func (c *collectionFixture) resolve() (TagScope, error) { return c.scope, nil }

func (c *collectionFixture) run(t *testing.T, q CollectionRequest) CollectionView {
	t.Helper()
	q.Revision = c.view.Revision
	v, err := c.DocumentCollections(t.Context(), "local", c.resolve, q)
	must(t, err)
	c.view = v
	return v
}

func collectionSetup(t *testing.T) *collectionFixture {
	t.Helper()
	f, scope := tagFixture(t)
	c := &collectionFixture{fixture: f, scope: scope}
	ctx := t.Context()
	b, _, err := f.loadTags(ctx, "local", scope.Root.Witness)
	must(t, err)
	for _, p := range []string{"Filed/Receipt.txt", "Studio/Manual.txt", "Pending.txt", "Blank.txt"} {
		path := filepath.Join(f.docs, p)
		must(t, os.MkdirAll(filepath.Dir(path), 0700))
		must(t, os.WriteFile(path, []byte("original"), 0600))
		file, ok := scope.Root.tagFile(ctx, p)
		if !ok {
			t.Fatal("missing original", p)
		}
		r := b.observe(file)
		switch p {
		case "Filed/Receipt.txt":
			r.Tags["music"] = Tag{Name: "Music", State: "saved"}
			r.Tags["receipts"] = Tag{Name: "Receipts", State: "saved"}
		case "Studio/Manual.txt":
			r.Tags["music"] = Tag{Name: "MUSIC", State: "saved"}
		case "Pending.txt":
			r.Tags["music"] = Tag{Name: "Music", State: "pending"}
			r.Tags["receipts"] = Tag{Name: "Receipts", State: "dismissed"}
			b.Draft = []TagEdit{{Path: p, Version: tagDigest(file), Action: "accept", From: "Music"}}
			b.Coverage.Scanned = true
			b.Last = []AwayFile{file}
		}
	}
	_, err = f.saveTags(ctx, "local", scope.Root.Witness, "", b)
	must(t, err)
	c.run(t, CollectionRequest{Action: "list"})
	return c
}

func TestTagCollectionsUseAllSavedDecisionsAndOnlyLiveOriginals(t *testing.T) {
	c := collectionSetup(t)
	ctx := t.Context()
	q := CollectionRequest{Action: "save", Name: "Purchases", Tags: []string{"Music", "Receipts"}}
	v := c.run(t, q)
	blank, receipt, manual := v.Files[0].Version, v.Files[1].Version, v.Files[3].Version
	if !slices.Equal(v.Collections[0].Members, []string{receipt}) || len(v.Files[2].Tags) != 0 {
		t.Fatal(v)
	}
	q.Any = true
	q.Name = "Either"
	v = c.run(t, q)
	if !slices.Equal(v.Collections[1].Members, []string{receipt, manual}) {
		t.Fatal(v)
	}
	id := v.Collections[0].ID
	c.run(t, CollectionRequest{Action: "exclude", ID: id, Version: receipt})
	v = c.run(t, CollectionRequest{Action: "include", ID: id, Version: blank})
	if !slices.Equal(v.Collections[0].Members, []string{blank}) || len(v.Collections[1].Members) != 2 || len(v.Files[0].Tags) > 0 {
		t.Fatal(v)
	}
	other, err := c.DocumentCollections(ctx, "another", c.resolve, CollectionRequest{Action: "list"})
	must(t, err)
	if len(other.Collections)+len(other.Files) != 0 {
		t.Fatal("owner leak")
	}
	c.scope.Root.Exclude = []string{"Filed"}
	file := filepath.Join(c.docs, "Blank.txt")
	must(t, os.Rename(file, file+".old"))
	must(t, os.WriteFile(file, []byte("original"), 0600))
	if _, err := c.DocumentCollections(ctx, "local", c.resolve, CollectionRequest{Action: "reset", ID: id, Version: blank, Revision: v.Revision}); !errors.Is(err, ErrChoice) {
		t.Fatal(err)
	}
	v = c.run(t, CollectionRequest{Action: "list"})
	if len(v.Files) != 2 || v.Unavailable != 2 || len(v.Collections[0].Exceptions) != 0 || len(v.Collections[0].Members) != 0 || !slices.Equal(v.Collections[1].Members, []string{manual}) {
		t.Fatal(v)
	}
}

func TestTagCollectionsConflictAndRecheckManager(t *testing.T) {
	c := collectionSetup(t)
	ctx := t.Context()
	first := c.view.Revision
	c.run(t, CollectionRequest{Action: "save", Name: "Music", Tags: []string{"music"}})
	for _, q := range []CollectionRequest{
		{Action: "save", Name: "Another", Tags: []string{"Music"}, Revision: first},
		{Action: "save", Name: "Another", Tags: []string{"Music", "music"}, Revision: c.view.Revision},
		{Action: "save", Name: "Another", Tags: []string{"Unknown"}, Revision: c.view.Revision},
		{Action: "include", ID: c.view.Selected, Version: "invented", Revision: c.view.Revision},
	} {
		if _, err := c.DocumentCollections(ctx, "local", c.resolve, q); !errors.Is(err, ErrChoice) {
			t.Fatal(q, err)
		}
	}
	calls := 0
	resolve := func() (TagScope, error) {
		scope := c.scope
		calls++
		if calls > 1 {
			scope.Instance = "other"
		}
		return scope, nil
	}
	if _, err := c.DocumentCollections(ctx, "local", resolve, CollectionRequest{Action: "list"}); !errors.Is(err, ErrLink) {
		t.Fatal(err)
	}
}

func TestTagCollectionsDismissalOnlyProjectsAccessibleTopics(t *testing.T) {
	c := collectionSetup(t)
	c.run(t, CollectionRequest{Action: "dismiss", Name: "Receipts"})
	v := c.run(t, CollectionRequest{Action: "list"})
	if !slices.Equal(v.Dismissed, []string{"Receipts"}) || len(v.Collections) > 0 {
		t.Fatal(v)
	}
	c.scope.Root.Exclude = []string{"Filed"}
	v = c.run(t, CollectionRequest{Action: "list"})
	if len(v.Dismissed) != 0 {
		t.Fatal("excluded evidence", v)
	}
	c.scope.Root.Exclude = nil
	c.run(t, CollectionRequest{Action: "list"})
	v = c.run(t, CollectionRequest{Action: "restore", Name: "Receipts"})
	if len(v.Dismissed) != 0 {
		t.Fatal(v)
	}
}
