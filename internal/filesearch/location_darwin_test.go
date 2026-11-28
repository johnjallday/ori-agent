//go:build darwin

package filesearch

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestWorkspaceQueriesOnlySearchExplicitlyConnectedGrants(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	f.ValidLink = func(string, string, WorkspaceMatch) bool { return true }
	must(t, os.WriteFile(filepath.Join(f.docs, "cue.txt"), nil, 0600))
	legacyLink(t, f, "local", "member", f.docs)
	source, err := f.choose(t, "documents")
	must(t, err)
	f.wg.Wait()
	query := func(id string) Page {
		p, err := f.QueryWorkspaces(ctx, "local", "cue", "", 1, map[string]bool{id: true})
		must(t, err)
		return p
	}
	if p := query("member"); len(p.Sources) != 0 || len(p.Hits) != 0 {
		t.Fatal("unpaired grant in workspace search")
	}
	review, err := f.ReviewSource(ctx, "local", source.ID)
	must(t, err)
	_, err = f.Connect(ctx, "local", review.ID, "member", "ref-member", true)
	must(t, err)
	if p := query("member"); len(p.Sources) != 1 || len(p.Hits) != 1 {
		t.Fatal("connected filename missing")
	}
	if p := query("another"); len(p.Sources) != 0 || len(p.Hits) != 0 {
		t.Fatal("unrelated source in workspace search")
	}
	if _, err := f.QueryWorkspaces(ctx, "local", "cue", "", 1, nil); err == nil {
		t.Fatal("missing scope widened")
	}
}

func TestLocationQueryScopesBeforePaging(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	var locations []string
	for i, parent := range []string{"archive", "incoming"} {
		f.pick = filepath.Join(f.home, parent, "Copies")
		must(t, os.MkdirAll(f.pick, 0700))
		for _, name := range []string{"a.pdf", "b.pdf"} {
			p := filepath.Join(f.pick, name)
			must(t, os.WriteFile(p, nil, 0600))
			stamp := time.Unix(int64(20-i), 0)
			must(t, os.Chtimes(p, stamp, stamp))
		}
		v, err := f.choose(t, "custom")
		must(t, err)
		f.wg.Wait()
		locations = append(locations, v.ID)
	}
	query := func(source, cursor string) (Page, error) {
		return f.QueryLocation(ctx, "local", ".PDF", source, cursor, 1)
	}
	all, err := query("", "")
	must(t, err)
	scoped, err := query(locations[1], "")
	must(t, err)
	if all.Hits[0].Source != locations[0] || scoped.Hits[0].Source != locations[1] || scoped.Next == "" {
		t.Fatal("location applied after pagination")
	}
	second, err := query(locations[1], scoped.Next)
	must(t, err)
	if len(second.Hits) != 1 || second.Hits[0].ID == scoped.Hits[0].ID || second.Next != "" {
		t.Fatal("unstable tied results")
	}
	for _, tc := range [][2]string{{locations[1], all.Next}, {"", scoped.Next}, {locations[0], scoped.Next}, {"Copies", ""}} {
		if _, err = query(tc[0], tc[1]); err != ErrMissing {
			t.Fatal("invalid scope/cursor accepted", err)
		}
	}
	if _, err = f.QueryLocation(ctx, "other", ".pdf", locations[1], "", 1); err != ErrMissing {
		t.Fatal("foreign scope accepted")
	}
	must(t, f.Refresh(ctx, "local", locations[1], 1))
	f.wg.Wait()
	if _, err = query(locations[1], scoped.Next); err != ErrMissing {
		t.Fatal("stale cursor accepted")
	}
	must(t, f.Remove(ctx, "local", locations[1]))
	if _, err = query(locations[1], ""); err != ErrMissing {
		t.Fatal("removed scope accepted")
	}
}
