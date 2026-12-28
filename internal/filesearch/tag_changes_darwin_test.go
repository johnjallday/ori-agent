package filesearch

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestDocumentTagDraftMergeAndUndoAcrossViews(t *testing.T) {
	f, scope := tagFixture(t)
	ctx := t.Context()
	resolve := func() (TagScope, error) { return scope, nil }
	call := func(q TagRequest) TagView {
		t.Helper()
		v, err := f.DocumentTags(ctx, "local", resolve, q)
		must(t, err)
		return v
	}
	reject := func(q TagRequest) {
		t.Helper()
		if _, err := f.DocumentTags(ctx, "local", resolve, q); err == nil {
			t.Fatal("stale edit accepted", q.Action)
		}
	}
	for _, name := range []string{"FabFilter receipt.txt", "FabFilter manual.txt"} {
		must(t, os.WriteFile(filepath.Join(f.docs, name), []byte("test"), 0600))
	}
	opts := call(TagRequest{Action: "options"})
	scan := call(TagRequest{Action: "names", Selection: &TagSelection{Tokens: []string{opts.Options[0].Token, opts.Options[1].Token}}})
	if len(scan.Files) != 2 {
		t.Fatal(scan)
	}
	a, b := scan.Files[0], scan.Files[1]
	edits := []TagEdit{{a.Path, a.Version, "accept", "Music production", ""}, {b.Path, b.Version, "accept", "Music production", ""}, {b.Path, b.Version, "rename", "FabFilter", "Music production"}}
	draft := call(TagRequest{Action: "draft", Revision: scan.Revision, Edits: edits})
	reopened := call(TagRequest{Action: "review"})
	if !slices.Equal(reopened.Draft, edits) || reopened.Revision != draft.Revision || reopened.Receipt != nil {
		t.Fatal(reopened)
	}
	scope.Root.Exclude = []string{b.Path}
	partial := call(TagRequest{Action: "review"})
	if !partial.StaleDraft || len(partial.Draft) != 1 {
		t.Fatal("expected one visible choice", partial)
	}
	scope.Root.Exclude = nil
	reject(TagRequest{Action: "apply", Revision: partial.Revision, Edits: partial.Draft})
	reject(TagRequest{Action: "apply", Revision: partial.Revision})
	applied := call(TagRequest{Action: "apply", Edits: edits, Revision: draft.Revision})
	if applied.Receipt == nil || applied.Receipt.Count != 2 || len(applied.Files[1].Tags) != 2 || len(applied.Draft) != 0 {
		t.Fatal(applied)
	}
	other := call(TagRequest{Action: "change", Reference: scope.Reference, Revision: applied.Revision, Edits: []TagEdit{{a.Path, a.Version, "dismiss", "Manuals", ""}}})
	reject(TagRequest{Action: "undo", Revision: applied.Revision})
	if len(other.Files[0].Tags) != 2 {
		t.Fatal(other)
	}
	back := call(TagRequest{Action: "undo", Revision: other.Revision})
	if len(back.Files[0].Tags) != 3 || back.Receipt.Count != 2 {
		t.Fatal(back)
	}
	restored := call(TagRequest{Action: "undo", Revision: back.Revision})
	if restored.Receipt != nil || !slices.Equal(restored.Files[1].Tags, b.Tags) {
		t.Fatal(restored)
	}
	stale := call(TagRequest{Action: "draft", Revision: restored.Revision, Edits: edits})
	must(t, os.WriteFile(filepath.Join(f.docs, b.Path), []byte("changed"), 0600))
	reject(TagRequest{Action: "apply", Edits: edits, Revision: stale.Revision})
	fresh := call(TagRequest{Action: "review"})
	if !fresh.StaleDraft || !slices.Equal(fresh.Files[0].Tags, a.Tags) {
		t.Fatal("partial apply", fresh)
	}
}

func TestDocumentTagUndoNeverWritesToReplacement(t *testing.T) {
	f, scope := tagFixture(t)
	ctx := context.Background()
	get := func() (TagScope, error) { return scope, nil }
	p := filepath.Join(f.docs, "Example.txt")
	must(t, os.WriteFile(p, []byte("one"), 0600))
	pin, ok := scope.Root.tagFile(ctx, "Example.txt")
	if !ok {
		t.Fatal("pin")
	}
	q := TagRequest{Action: "change", Reference: "link", Edits: []TagEdit{{pin.Path, tagDigest(pin), "add", "", "Manual"}}}
	result, err := f.DocumentTags(ctx, "local", get, q)
	must(t, err)
	must(t, os.Rename(p, p+".old"))
	must(t, os.WriteFile(p, []byte("one"), 0600))
	q.Revision = result.Revision
	for _, r := range []TagRequest{q, {Action: "undo", Revision: result.Revision}} {
		if _, e := f.DocumentTags(ctx, "local", get, r); e == nil {
			t.Fatal("accepted stale write")
		}
	}
	review, err := f.DocumentTags(ctx, "local", get, TagRequest{Action: "review"})
	must(t, err)
	if review.Receipt != nil || !review.StaleUndo || len(review.Files) != 0 {
		t.Fatal(review)
	}
}
