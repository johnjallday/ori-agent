package filesearch

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestBackgroundChangeBatchAndReconciliation(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	path := func(name string) string { return filepath.Join(f.docs, name) }
	write := func(name string) { must(t, os.WriteFile(path(name), []byte(name), 0600)) }
	write("Song.wav")
	write("Same.txt")
	write("Gone.wav")
	v, err := f.choose(t, "documents")
	must(t, err)
	f.wg.Wait()
	get := func(term string) Hit {
		page, err := f.Query(ctx, "local", term, "", 1)
		must(t, err)
		if len(page.Hits) == 0 {
			return Hit{}
		}
		return page.Hits[0]
	}
	old, same := get("Song"), get("Same")
	if f.SetUpdates(ctx, "other", v.ID, 1, true) != ErrMissing {
		t.Fatal("another owner enabled updates")
	}
	// Drive the same bounded publication point without relying on event timing.
	_, err = f.DB.Exec(`UPDATE filename_sources SET background=1 WHERE id=?`, v.ID)
	must(t, err)
	tr := &tracker{cancel: func() {}}
	f.trackers[v.ID] = tr
	must(t, os.Rename(path("Song.wav"), path("Remix.wav")))
	write("New.wav")
	write("Missed.wav")
	must(t, os.Remove(path("Gone.wav")))
	must(t, f.recheck(ctx, *v, tr, []string{"Song.wav", "Remix.wav", "New.wav", "Gone.wav"}, false))
	now := get("Remix")
	if now.Previous != "Song.wav" || !now.FirstSeen.Equal(*old.FirstSeen) || get("Song").ID != "" || get("Gone").ID != "" || get("Missed").ID != "" || get("New").ID == "" {
		t.Fatal("not incremental", now)
	}
	must(t, f.recheck(ctx, *v, tr, nil, true))
	if get("Missed").ID == "" || get("Same").ID != same.ID || get("Remix").ID != now.ID {
		t.Fatal("missed event reconciliation rewrote unchanged files")
	}
	must(t, f.Remove(ctx, "local", v.ID))
	if f.recheck(ctx, *v, tr, []string{"New.wav"}, false) != ErrMissing {
		t.Fatal("late check survived revocation")
	}
}

func TestUpdatesResumeOnlyByConsentAndRevokeDurably(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	v, err := f.choose(t, "documents")
	must(t, err)
	f.wg.Wait()
	must(t, f.SetUpdates(ctx, "local", v.ID, 1, true))
	restart := func() { f.Close(); f.Service, err = New(ctx, f.Options); must(t, err) }
	p := filepath.Join(f.docs, "Late.txt")
	must(t, os.WriteFile(p, nil, 0600))
	restart()
	for deadline := time.Now().Add(5 * time.Second); ; {
		ss, err := f.Sources(ctx, "local")
		must(t, err)
		if ss[0].Count == 1 && ss[0].Background {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal(ss)
		}
		time.Sleep(50 * time.Millisecond)
	}
	must(t, f.SetUpdates(ctx, "local", v.ID, 1, false))
	restart()
	if len(f.trackers) != 0 {
		t.Fatal("disabled tracker returned")
	}
	must(t, f.SetUpdates(ctx, "local", v.ID, 1, true))
	started := make(chan struct{})
	f.afterPublish = func(ctx context.Context) { close(started); <-ctx.Done() }
	must(t, f.Refresh(ctx, "local", v.ID, 1))
	<-started
	must(t, f.Remove(ctx, "local", v.ID))
	restart()
	page, err := f.Query(ctx, "local", "Late", "", 1)
	must(t, err)
	if len(page.Hits)+len(page.Sources)+len(f.trackers) > 0 {
		t.Fatal("withdrawal not durable")
	}
	_, err = os.Stat(p)
	must(t, err)
}
