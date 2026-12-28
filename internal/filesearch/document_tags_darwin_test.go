package filesearch

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func tagFixture(t *testing.T) (*fixture, TagScope) {
	t.Helper()
	f := setup(t)
	root, err := f.AwayRoot(t.Context(), "local", "documents", nil)
	must(t, err)
	return f, TagScope{ReadBinding: "read", Root: root, Workspace: "docs", Reference: "link", Instance: "lead", Manager: "Arthur"}
}

func TestDocumentTagsFollowVerifiedMovesOnly(t *testing.T) {
	ctx := t.Context()
	f, scope := tagFixture(t)
	resolve := func() (TagScope, error) { return scope, nil }
	old := filepath.Join(f.docs, "Example.txt")
	must(t, os.WriteFile(old, []byte("original"), 0600))
	pin, ok := scope.Root.tagFile(ctx, "Example.txt")
	if !ok {
		t.Fatal("missing pin")
	}
	b, rev, err := f.loadTags(ctx, "local", scope.Root.Witness)
	must(t, err)
	r := b.observe(pin)
	r.Tags["saved"] = Tag{"Saved", "saved", "old name"}
	r.Tags["pending"] = Tag{"Pending", "pending", "old name"}
	r.Tags["skip"] = Tag{"Skip", "dismissed", ""}
	first, err := f.saveTags(ctx, "local", scope.Root.Witness, rev, b)
	must(t, err)
	if _, e := f.saveTags(ctx, "local", scope.Root.Witness, rev, b); !errors.Is(e, ErrChoice) {
		t.Fatal("concurrent insert", e)
	}
	review := TagRequest{Action: "review"}
	v, err := f.DocumentTags(ctx, "local", resolve, review)
	must(t, err)
	if len(v.Files) != 1 || len(v.Files[0].Tags) != 2 || v.Revision != first {
		t.Fatal(v)
	}
	v, err = f.DocumentTags(ctx, "someone", resolve, review)
	must(t, err)
	if len(v.Files) > 0 {
		t.Fatal("owner leak")
	}
	must(t, os.Mkdir(filepath.Join(f.docs, "Filed"), 0700))
	dest := filepath.Join(f.docs, "Filed", "New.txt")
	must(t, os.Rename(old, dest))
	must(t, os.WriteFile(old, []byte("original"), 0600))
	v, err = f.DocumentTags(ctx, "local", resolve, review)
	must(t, err)
	if len(v.Files) > 0 || v.Unavailable != 1 {
		t.Fatal("replacement inherited review", v)
	}
	q := TagRequest{Action: "rows", Reference: "link", Paths: []string{"Example.txt", "Filed/New.txt", "../outside"}}
	v, err = f.DocumentTags(ctx, "local", resolve, q)
	must(t, err)
	if len(v.Files) != 2 || len(v.Files[0].Tags) != 0 || len(v.Files[1].Tags) != 1 || v.Files[1].Tags[0] != (Tag{"Saved", "saved", ""}) {
		t.Fatal(v)
	}
	if _, e := f.saveTags(ctx, "local", scope.Root.Witness, first, b); !errors.Is(e, ErrChoice) {
		t.Fatal("stale edit", e)
	}
	after, _, err := f.loadTags(ctx, "local", scope.Root.Witness)
	must(t, err)
	if after.Records[pin.ObjectID()].Tags["skip"].State != "dismissed" {
		t.Fatal("dismissal lost")
	}
	scope.Root.Exclude = []string{"Filed"}
	v, err = f.DocumentTags(ctx, "local", resolve, review)
	must(t, err)
	if len(v.Files) > 0 {
		t.Fatal("denied evidence")
	}
}

func TestDocumentTagsRejectLinksAndRevocation(t *testing.T) {
	f, scope := tagFixture(t)
	path := filepath.Join(f.docs, "name.txt")
	must(t, os.WriteFile(path, []byte("example"), 0600))
	must(t, os.Symlink(path, filepath.Join(f.docs, "link.txt")))
	must(t, os.Link(path, filepath.Join(f.docs, "hard.txt")))
	for _, p := range []string{"link.txt", "name.txt", "hard.txt"} {
		if _, ok := scope.Root.tagFile(t.Context(), p); ok {
			t.Fatal(p)
		}
	}
	calls := 0
	resolve := func() (TagScope, error) {
		calls++
		if calls > 1 {
			scope.Instance = "new"
		}
		return scope, nil
	}
	if _, err := f.DocumentTags(t.Context(), "local", resolve, TagRequest{Action: "review"}); !errors.Is(err, ErrLink) {
		t.Fatal(err)
	}
}

func TestDocumentTagOptionsStayTopLevelAndRejectReplacements(t *testing.T) {
	f, scope := tagFixture(t)
	dir := filepath.Join(f.docs, "Filed")
	must(t, os.Mkdir(dir, 0700))
	must(t, os.WriteFile(filepath.Join(dir, "Hidden.pdf"), []byte("private"), 0600))
	must(t, os.WriteFile(filepath.Join(f.docs, "Loose.txt"), []byte("loose"), 0600))
	options, limited, err := scope.Root.tagOptions(t.Context())
	must(t, err)
	if limited || len(options) != 2 || !options[0].Folder || options[1].Name != "Loose.txt" {
		t.Fatal(options, limited)
	}
	must(t, os.Rename(dir, filepath.Join(f.docs, "Moved")))
	must(t, os.Mkdir(dir, 0700))
	scope.Root.Exclude = []string{"Moved", "Loose.txt"}
	next, _, err := scope.Root.tagOptions(t.Context())
	must(t, err)
	if len(next) != 1 || next[0].Token == options[0].Token {
		t.Fatal(next)
	}
}
