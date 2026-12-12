package filesearch

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestHistoryAndWorkspaceActionsRequireCurrentLinkAndObject(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	linked := true
	f.ValidLink = func(string, string, WorkspaceMatch) bool { return linked }
	legacyLink(t, f, "local", "music", f.docs)
	p := filepath.Join(f.docs, "Song.wav")
	must(t, os.WriteFile(p, nil, 0600))
	r := reviewPick(t, f, f.docs)
	conn, err := f.Connect(ctx, "local", r.ID, "music", "ref-music", true)
	must(t, err)
	f.wg.Wait()
	f.Filing = func(_ context.Context, owner string, m WorkspaceMatch, root, term string) ([]HistoryEvent, error) {
		if m.Link != "ref-music" || owner != "local" || root != f.docs || term != "Song" {
			t.Fatal("history widened")
		}
		return []HistoryEvent{{Name: "Song.wav", Outcome: "Filed to Music."}}, nil
	}
	history := func() error { _, err := f.History(ctx, "local", conn.Source, "Song"); return err }
	must(t, history())
	must(t, os.Rename(p, filepath.Join(f.docs, "Mix.wav")))
	must(t, f.Refresh(ctx, "local", conn.Source, 1))
	f.wg.Wait()
	page, err := f.Query(ctx, "local", "mix", "", 1)
	must(t, err)
	if len(page.Hits) != 1 || page.Hits[0].Previous != "Song.wav" || page.Hits[0].Relocated == nil || page.Hits[0].LastKnown {
		t.Fatal(page)
	}
	h := page.Hits[0]
	open := func() error {
		_, err := f.OpenWorkspace(ctx, "local", h.ID, h.Generation, "music", "ref-music")
		return err
	}
	must(t, open())
	t.Setenv("ORI_NO_DESKTOP_OPEN", "0")
	f.dispatch = func(context.Context, string, string) error { return nil }
	reveal := func() error { return f.ActLinked(ctx, "local", h.ID, h.Generation, true, "music", "ref-music") }
	must(t, reveal())
	linked = false
	must(t, f.Act(ctx, "local", h.ID, h.Generation, true))
	if history() != ErrMissing || open() != ErrMissing || reveal() != ErrMissing {
		t.Fatal("unlinked workspace retained access")
	}
	linked = true
	must(t, os.Rename(filepath.Join(f.docs, "Mix.wav"), p))
	must(t, os.WriteFile(filepath.Join(f.docs, "Mix.wav"), nil, 0600))
	if open() != ErrMissing {
		t.Fatal("replacement opened workspace")
	}
	page, err = f.Query(ctx, "local", "mix", "", 1)
	must(t, err)
	if !page.Hits[0].LastKnown || page.Hits[0].Reader != "" {
		t.Fatal(page)
	}
}

func TestNativeActionChecksOriginalIdentityAndExpiry(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	v, err := f.choose(t, "documents")
	must(t, err)
	f.wg.Wait()
	p := filepath.Join(f.docs, "Native.wav")
	must(t, os.WriteFile(p, nil, 0600))
	f.Native = func(context.Context, []string, string) ([]string, error) { return []string{p}, nil }
	page, err := f.Query(ctx, "local", "Native", "", 10)
	must(t, err)
	if len(page.Hits) != 1 || !page.Hits[0].Native {
		t.Fatal(page)
	}
	f.dispatch = func(context.Context, string, string) error { return nil }
	t.Setenv("ORI_NO_DESKTOP_OPEN", "0")
	h := page.Hits[0]
	reveal := func() error { return f.Act(ctx, "local", h.ID, h.Generation, true) }
	must(t, reveal())
	must(t, os.Rename(p, p+"-before"))
	must(t, os.WriteFile(p, nil, 0600))
	if reveal() != ErrMissing {
		t.Fatal("substitute revealed")
	}
	must(t, os.Remove(p))
	must(t, os.Rename(p+"-before", p))
	must(t, f.Remove(ctx, "local", v.ID))
	if reveal() != ErrMissing {
		t.Fatal("retired action revived")
	}
}
