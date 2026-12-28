package filesearch

import (
	"errors"
	"fmt"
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

func TestTagCollectionsDatesPinsAndUndo(t *testing.T) {
	c := collectionSetup(t)
	ctx := t.Context()
	v := c.run(t, CollectionRequest{Action: "save", Name: "Music", Tags: []string{"music"}})
	q := CollectionRequest{Action: "pin", ID: v.Selected, Version: v.Files[2].Version, Revision: v.Revision}
	if _, err := c.DocumentCollections(ctx, "local", c.resolve, q); !errors.Is(err, ErrChoice) {
		t.Fatal("nonmember pin", err)
	}
	file := v.Files[1]
	q.Version = file.Version
	v = c.run(t, q)
	initial := v.Collections[0].Joined[file.Version]
	if initial == 0 || !slices.Equal(v.Collections[0].Pins, []string{file.Version}) {
		t.Fatal(v)
	}
	// Give the saved date a deterministic distance from a later write.
	book, rev, err := c.loadTags(ctx, "local", c.scope.Root.Witness)
	must(t, err)
	for id, r := range book.Records {
		if r.File.Path == file.Path {
			book.Collections[0].Joined[id] = 123
		}
	}
	rev, err = c.saveTags(ctx, "local", c.scope.Root.Witness, rev, book)
	must(t, err)
	change, err := c.DocumentTags(ctx, "local", c.resolve, TagRequest{Action: "change", Reference: "link", Revision: rev, Edits: []TagEdit{{Path: file.Path, Version: file.Version, Action: "remove", From: "Music"}}})
	must(t, err)
	v = c.run(t, CollectionRequest{Action: "list"})
	if len(v.Collections[0].Pins) != 0 || len(v.Collections[0].Joined) != 1 {
		t.Fatal(v)
	}
	_, err = c.DocumentTags(ctx, "local", c.resolve, TagRequest{Action: "undo", Revision: change.Revision})
	must(t, err)
	v = c.run(t, CollectionRequest{Action: "list"})
	if v.Collections[0].Joined[file.Version] != 123 || len(v.Collections[0].Pins) != 1 {
		t.Fatal(v)
	}
	must(t, os.Rename(filepath.Join(c.docs, file.Path), filepath.Join(c.docs, "Moved.txt")))
	must(t, os.WriteFile(filepath.Join(c.docs, file.Path), []byte("original"), 0600))
	v = c.run(t, CollectionRequest{Action: "list"})
	if len(v.Collections[0].Pins) != 0 {
		t.Fatal("replacement inherited pin")
	}
	rows, err := c.DocumentTags(ctx, "local", c.resolve, TagRequest{Action: "rows", Reference: "link", Paths: []string{"Moved.txt"}})
	must(t, err)
	v = c.run(t, CollectionRequest{Action: "list"})
	version := rows.Files[0].Version
	if v.Collections[0].Joined[version] != 123 || !slices.Equal(v.Collections[0].Pins, []string{version}) {
		t.Fatal(v)
	}
}

func TestTagCollectionsOnlySearchAuthorizedMemberPassages(t *testing.T) {
	c := collectionSetup(t)
	ctx := t.Context()
	v := c.run(t, CollectionRequest{Action: "save", Name: "Music", Tags: []string{"Music"}})
	q := CollectionRequest{Action: "passages", ID: v.Selected, Term: "original"}
	if v.Search != nil || c.run(t, q).Search.Checked != 0 {
		t.Fatal("implicit content access")
	}
	_, err := c.choose(t, "documents")
	must(t, err)
	source := c.await(t, "ready")
	grant := LibraryRequest{Action: "index", Source: source.ID, Generation: source.Generation}
	must(t, c.changeLibrary(ctx, "local", grant))
	// A document added after the approved index has filename coverage only.
	must(t, os.WriteFile(filepath.Join(c.docs, "Studio/Manual.txt"), []byte("changed"), 0600))
	v = c.run(t, q)
	if v.Search.Checked != 1 || len(v.Search.Hits) != 1 || v.Search.Hits[v.Files[1].Version].Text != "original" {
		t.Fatal(v.Search)
	}
	if c.run(t, CollectionRequest{Action: "list"}).Search != nil {
		t.Fatal("leaked text on open")
	}
	grant.Action = "revoke"
	must(t, c.DB.QueryRowContext(ctx, "SELECT epoch FROM library_sources WHERE source=?", source.ID).Scan(&grant.Epoch))
	must(t, c.changeLibrary(ctx, "local", grant))
	if c.run(t, q).Search.Checked != 0 {
		t.Fatal("revoked passage remained")
	}
}

func TestTagCollectionsUndoOnlyTheChosenCollection(t *testing.T) {
	c := collectionSetup(t)
	v := c.run(t, CollectionRequest{Action: "save", Name: "Studio", Tags: []string{"Music", "Receipts"}})
	id := v.Selected
	edit := CollectionRequest{Action: "save", ID: id, Name: "Either", Tags: []string{"Music", "Receipts"}, Any: true}
	v = c.run(t, edit)
	if len(v.Collections[0].Members) != 2 || v.Collections[0].Name != "Either" {
		t.Fatal(v)
	}
	undo := CollectionRequest{Action: "undo", ID: id}
	v = c.run(t, undo)
	if len(v.Collections[0].Members) != 1 || v.Collections[0].Name != "Studio" {
		t.Fatal(v)
	}
	c.run(t, CollectionRequest{Action: "exclude", ID: id, Version: v.Files[1].Version})
	v = c.run(t, CollectionRequest{Action: "reset", ID: id, Version: v.Files[1].Version})
	if len(v.Collections[0].Members) != 1 {
		t.Fatal(v)
	}
	v = c.run(t, undo)
	if len(v.Collections[0].Members) != 0 {
		t.Fatal(v)
	}
	c.run(t, undo)
	v = c.run(t, CollectionRequest{Action: "remove", ID: id})
	if v.Undo == nil || v.Undo.ID != id || len(v.Collections) > 0 {
		t.Fatal(v)
	}
	rev, err := c.DocumentTags(t.Context(), "local", c.resolve, TagRequest{Action: "browse"})
	must(t, err)
	file := v.Files[1]
	_, err = c.DocumentTags(t.Context(), "local", c.resolve, TagRequest{Action: "change", Reference: "link", Revision: rev.Revision, Edits: []TagEdit{{Path: file.Path, Version: file.Version, Action: "remove", From: "Music"}}})
	must(t, err)
	if _, err = c.DocumentCollections(t.Context(), "local", c.resolve, CollectionRequest{Action: "undo", ID: id, Revision: v.Revision}); !errors.Is(err, ErrChoice) {
		t.Fatal("stale undo", err)
	}
	c.run(t, CollectionRequest{Action: "list"})
	v = c.run(t, undo)
	if len(v.Collections[0].Members) != 0 || len(v.Files[1].Tags) != 1 {
		t.Fatal("restored an old tag or member", v)
	}
	v = c.run(t, undo)
	if len(v.Collections) > 0 || v.Undo != nil {
		t.Fatal(v)
	}
}

func TestTagCollectionsIncludeUnreviewedFileAndKeepItAcrossReviews(t *testing.T) {
	c := collectionSetup(t)
	ctx := t.Context()
	v := c.run(t, CollectionRequest{Action: "save", Name: "Records", Tags: []string{"Receipts"}})
	must(t, os.WriteFile(filepath.Join(c.docs, "Other.txt"), []byte("extra"), 0600))
	rows, err := c.DocumentTags(ctx, "local", c.resolve, TagRequest{Action: "rows", Reference: "link", Paths: []string{"Other.txt"}})
	must(t, err)
	q := CollectionRequest{Action: "include", ID: v.Selected, Path: "Other.txt", Version: rows.Files[0].Version}
	v = c.run(t, q)
	if len(v.Collections[0].Members) != 2 {
		t.Fatal(v)
	}
	c.run(t, CollectionRequest{Action: "remove", ID: q.ID})
	opts, err := c.DocumentTags(ctx, "local", c.resolve, TagRequest{Action: "options"})
	must(t, err)
	_, err = c.DocumentTags(ctx, "local", c.resolve, TagRequest{Action: "names", Revision: opts.Revision, Selection: &TagSelection{Tokens: []string{opts.Options[0].Token}}})
	must(t, err)
	c.run(t, CollectionRequest{Action: "list"})
	v = c.run(t, CollectionRequest{Action: "undo", ID: q.ID})
	if v.Collections[0].Exceptions[q.Version] != "include" {
		t.Fatal(v)
	}
}

func TestTagCollectionsLargeOverlappingRulesAcrossSelections(t *testing.T) {
	c := collectionSetup(t)
	ctx := t.Context()
	book, rev, err := c.loadTags(ctx, "local", c.scope.Root.Witness)
	must(t, err)
	for i := range tagScanLimit + 1 {
		path := fmt.Sprintf("Note %04d.txt", i)
		must(t, os.WriteFile(filepath.Join(c.docs, path), nil, 0600))
		file, ok := c.scope.Root.tagFile(ctx, path)
		if !ok {
			t.Fatal(path)
		}
		r := book.observe(file)
		r.Tags["large"] = Tag{Name: "Large", State: "saved"}
		if i%2 == 0 {
			r.Tags["even"] = Tag{Name: "Even", State: "saved"}
		}
	}
	_, err = c.saveTags(ctx, "local", c.scope.Root.Witness, rev, book)
	must(t, err)
	c.run(t, CollectionRequest{Action: "list"})
	c.run(t, CollectionRequest{Action: "save", Name: "Both", Tags: []string{"Large", "Even"}})
	v := c.run(t, CollectionRequest{Action: "save", Name: "Either", Tags: []string{"Large", "Even"}, Any: true})
	if len(v.Collections[0].Members) != 501 || len(v.Collections[1].Members) != 1001 {
		t.Fatal("last selection truncated the results or overlap counted twice")
	}
}

func TestTagCollectionsFilesReceiptOutsideLatestReview(t *testing.T) {
	c := collectionSetup(t)
	ctx := t.Context()
	file := c.view.Files[1]
	call := func(q TagRequest) TagView {
		t.Helper()
		view, err := c.DocumentTags(ctx, "local", c.resolve, q)
		must(t, err)
		return view
	}
	rev := call(TagRequest{Action: "browse"}).Revision
	call(TagRequest{Action: "change", Reference: "link", Revision: rev,
		Edits: []TagEdit{{Path: file.Path, Version: file.Version, Action: "remove", From: "Music"}}})
	c.scope.Root.Exclude = []string{"Filed"}
	hidden := call(TagRequest{Action: "review"})
	if hidden.Receipt != nil || !hidden.StaleUndo {
		t.Fatal("excluded file in receipt", hidden)
	}
	c.scope.Root.Exclude = nil
	visible := call(TagRequest{Action: "review"})
	if visible.Receipt == nil || visible.StaleUndo || len(visible.Files) != 1 || visible.Files[0].Path != "Pending.txt" {
		t.Fatal("lost receipt or expanded review", visible)
	}
	call(TagRequest{Action: "undo", Revision: visible.Revision})
	if !slices.Contains(c.run(t, CollectionRequest{Action: "list"}).Files[1].Tags, "MUSIC") {
		t.Fatal("tag was not restored")
	}
}

func TestTagCollectionsUnicodeBrowseAndRuleAgree(t *testing.T) {
	c := collectionSetup(t)
	ctx := t.Context()
	b, rev, err := c.loadTags(ctx, "local", c.scope.Root.Witness)
	must(t, err)
	for _, r := range b.Records {
		for path, name := range map[string]string{"Filed/Receipt.txt": "Straße", "Studio/Manual.txt": "STRASSE"} {
			if path == r.File.Path {
				r.Tags[folded(name)] = Tag{Name: name, State: "saved"}
			}
		}
	}
	_, err = c.saveTags(ctx, "local", c.scope.Root.Witness, rev, b)
	must(t, err)
	browse, err := c.DocumentTags(ctx, "local", c.resolve, TagRequest{Action: "browse"})
	must(t, err)
	name := browse.TagAliases["Straße"]
	if name != "STRASSE" || !slices.Contains(browse.Files[1].Tags, Tag{Name: name, State: "saved"}) {
		t.Fatal("inconsistent filter", browse)
	}
	c.run(t, CollectionRequest{Action: "list"})
	v := c.run(t, CollectionRequest{Action: "save", Name: "Travel", Tags: []string{name}})
	if len(v.Collections[0].Members) != 2 {
		t.Fatal(v)
	}
	rows, err := c.DocumentTags(ctx, "local", c.resolve, TagRequest{Action: "rows", Reference: "link", Paths: []string{"Filed/Receipt.txt"}})
	must(t, err)
	if !slices.Contains(rows.Files[0].Tags, Tag{Name: "Straße", State: "saved"}) {
		t.Fatal("changed the original spelling", rows)
	}
}
