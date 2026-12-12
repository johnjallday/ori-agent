package filesearch

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

func TestIndexOnlyTypeDatesRankingAndRefresh(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	before := time.Now().Add(-time.Hour).UTC().Truncate(time.Second)
	for i, name := range []string{"Vocals.wav", "Vocals.wav.bak", "My Vocals.wav", "Vocals.WAV 2.wav"} {
		p := filepath.Join(f.docs, name)
		must(t, os.WriteFile(p, nil, 0600))
		stamp := before.Add(time.Duration(i) * time.Minute)
		must(t, os.Chtimes(p, stamp, stamp))
	}
	v, err := f.choose(t, "documents")
	must(t, err)
	f.wg.Wait()
	f.Native = func(context.Context, []string, string) ([]string, error) {
		t.Error("local-only sent a native request")
		return nil, nil
	}
	q := Request{Term: "VOCALS.WAV", Filters: Filters{Type: "WAV", LocalOnly: true, From: &before}, Limit: 2}
	page, err := f.Search(ctx, "local", q)
	must(t, err)
	if len(page.Hits) != 2 || page.Hits[0].Name != "Vocals.wav" || page.Hits[1].Name != "Vocals.WAV 2.wav" || page.Next == "" {
		t.Fatal(page)
	}
	seen := page.Hits[0].FirstSeen
	if seen == nil || !seen.After(before) || page.Hits[0].Downloaded != nil {
		t.Fatal(page)
	}
	q.Cursor = page.Next
	q.Type = "txt"
	if _, err = f.Search(ctx, "local", q); err != ErrMissing {
		t.Fatal("cursor crossed filters")
	}
	q.Type = ".wav"
	page, err = f.Search(ctx, "local", q)
	must(t, err)
	if len(page.Hits) != 1 || page.Hits[0].Name != "My Vocals.wav" || page.Next != "" {
		t.Fatal(page)
	}
	q.Cursor = ""
	q.Date = "downloaded"
	page, err = f.Search(ctx, "local", q)
	must(t, err)
	if len(page.Hits) != 0 {
		t.Fatal("invented a download")
	}
	q.Date = "first_seen"
	q.Before = seen
	page, err = f.Search(ctx, "local", q)
	must(t, err)
	if len(page.Hits) != 0 {
		t.Fatal("upper bound inclusive")
	}
	must(t, f.Refresh(ctx, "local", v.ID, 1))
	f.wg.Wait()
	q.Before = nil
	page, err = f.Search(ctx, "local", q)
	must(t, err)
	if len(page.Hits) != 2 || !seen.Equal(*page.Hits[0].FirstSeen) {
		t.Fatal("first seen changed", page)
	}
	for _, bad := range []Filters{{Date: "created"}, {Type: "../foo"}, {From: seen, Before: &before}} {
		if _, err = f.Search(ctx, "local", Request{Filters: bad}); err != ErrRequest {
			t.Fatal(bad)
		}
	}
}

func TestHybridVerifiesHintsAndPinsPagination(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	name := "Vocals.wav"
	path := func(sub string) string { return filepath.Join(f.docs, sub, name) }
	makeFile := func(sub string) {
		must(t, os.MkdirAll(filepath.Dir(path(sub)), 0700))
		must(t, os.WriteFile(path(sub), nil, 0600))
	}
	makeFile("a")
	paused, release := make(chan struct{}), make(chan struct{})
	f.afterPublish = func(ctx context.Context) {
		select {
		case <-paused:
			return
		default:
			close(paused)
		}
		select {
		case <-release:
		case <-ctx.Done():
		}
	}
	v, err := f.choose(t, "documents")
	must(t, err)
	<-paused
	for _, d := range []string{"b", "vendor", ".private", "archive.app", "../outside", "twice"} {
		makeFile(d)
	}
	must(t, os.Link(path("twice"), filepath.Join(f.docs, "other.wav")))
	must(t, os.Symlink(filepath.Join(f.home, "outside"), filepath.Join(f.docs, "alias")))
	calls := 0
	f.Native = func(_ context.Context, roots []string, term string) ([]string, error) {
		calls++
		if !slices.Equal(roots, []string{f.docs}) || term != "vocals" {
			t.Error(roots, term)
		}
		return []string{path("a"), path("b"), path("b"), path(".private"), path("../outside"), path("alias"), path("vendor"), path("twice"), path("archive.app"), path("missing"), f.docs + "/vendor/../b/" + name}, nil
	}
	one, err := f.Query(ctx, "local", "vocals", "", 1)
	must(t, err)
	if len(one.Hits) != 1 || one.Sources[0].State != "mapping" || one.Next == "" {
		t.Fatal(one)
	}
	close(release)
	f.wg.Wait()
	two, err := f.Query(ctx, "local", "vocals", one.Next, 1)
	must(t, err)
	if len(two.Hits) != 1 || two.Next != "" || one.Hits[0].Native == two.Hits[0].Native || calls != 1 {
		t.Fatal(one, two, calls)
	}
	parents := []string{one.Hits[0].Parent, two.Hits[0].Parent}
	slices.Sort(parents)
	if !slices.Equal(parents, []string{"a", "b"}) {
		t.Fatal(parents)
	}
	repeated, err := f.Query(ctx, "local", "vocals", "", 25)
	must(t, err)
	if len(repeated.Hits) != 2 || repeated.Hits[0].ID != one.Hits[0].ID || repeated.Hits[1].ID != two.Hits[0].ID {
		t.Fatal("Find to Files lost the verified selection", repeated)
	}
	must(t, f.Remove(ctx, "local", v.ID))
	if len(f.lookups) != 0 {
		t.Fatal("retained revoked cache")
	}
}

func TestSlowOrUnavailableNativeDoesNotBlockLocalOrRemoval(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	must(t, os.WriteFile(filepath.Join(f.docs, "Song.txt"), nil, 0600))
	v, err := f.choose(t, "documents")
	must(t, err)
	f.wg.Wait()
	for _, failure := range []error{nil, errors.New("offline"), context.DeadlineExceeded} {
		f.Native = func(ctx context.Context, _ []string, _ string) ([]string, error) {
			if failure == context.DeadlineExceeded {
				<-ctx.Done()
			}
			return nil, failure
		}
		page, err := f.Query(ctx, "local", "Song", "", 1)
		must(t, err)
		if len(page.Hits) != 1 {
			t.Fatal(page)
		}
	}
	// A timed-out provider may still be relinquishing the single native slot.
	select {
	case f.nativeBusy <- struct{}{}:
		<-f.nativeBusy
	case <-time.After(time.Second):
		t.Fatal("provider did not yield after cancellation")
	}
	started, release := make(chan struct{}), make(chan struct{})
	f.Native = func(ctx context.Context, _ []string, _ string) ([]string, error) {
		close(started)
		<-release
		return []string{filepath.Join(f.docs, "Song.txt")}, nil
	}
	done := make(chan error, 1)
	go func() { _, e := f.Query(ctx, "local", "Song", "", 1); done <- e }()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("native did not start")
	}
	must(t, f.Remove(ctx, "local", v.ID))
	close(release)
	if <-done != ErrMissing {
		t.Fatal("late native response survived revocation")
	}
}
