package savedlinks

import (
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

const mine = "https://example.com/@me"

func ticked(names ...string) (entries []KeepEntry) {
	for _, name := range names {
		entries = append(entries, KeepEntry{URL: "https://example.com/" + name, Title: strings.ToUpper(name)})
	}
	return entries
}

func shown(items []Item) (out string) {
	for _, item := range items {
		out += fmt.Sprintf("%s:%s ", item.Title, item.Mark)
	}
	return strings.TrimSpace(out)
}

func libraryOf(t *testing.T, s *Store, owner string) Library {
	t.Helper()
	library, err := s.Library(t.Context(), owner)
	if err != nil {
		t.Fatal(err)
	}
	return library
}

func TestKeepPageLandsWholeInTheFeedsOrderAndDoublesNothing(t *testing.T) {
	path := filepath.Join(t.TempDir(), "db")
	s := openStore(t, path)
	ctx := t.Context()
	old, _, err := s.Save(ctx, "local", Save{URL: "https://example.com/b", Title: "mine already", Note: "n"})
	if err != nil || old.Mark != MarkSaved {
		t.Fatal(old, err)
	}
	read := time.Now().Add(-time.Hour).Truncate(time.Millisecond).UTC()
	in := Keep{URL: mine, ReadAt: read, Entries: append(ticked("a", "b", "c"), ticked("a")...)}
	got, made, err := s.KeepPage(ctx, "local", in)
	if err != nil || made != 2 || shown(got.Items) != "A:made C:made mine already:saved" {
		t.Fatalf("keep = %q, %d made, %v", shown(got.Items), made, err)
	}
	if got.Items[2].Note != "n" || got.Items[2].Revision != old.Revision {
		t.Errorf("the save from before changed: %+v", got.Items[2])
	}
	if len(got.Pages) != 1 || got.Pages[0].URL != mine || got.Pages[0].Host != "example.com" || !got.Pages[0].ReadAt.Equal(read) {
		t.Errorf("pages = %+v", got.Pages)
	}
	again, made, err := s.KeepPage(ctx, "local", in)
	if err != nil || made != 0 || !reflect.DeepEqual(again, got) {
		t.Errorf("the same Keep again = %d made, %+v %v", made, again, err)
	}
	// A later read moves the page's date, an older one left open does not.
	later := in
	later.ReadAt, later.Entries = read.Add(time.Minute), ticked("d")
	if got, _, err = s.KeepPage(ctx, "local", later); err != nil || len(got.Pages) != 1 || !got.Pages[0].ReadAt.Equal(later.ReadAt) || shown(got.Items[:1]) != "D:made" {
		t.Errorf("later = %+v %v", got.Pages, err)
	}
	// Removed in another window since the read: it is kept again.
	if err := s.Remove(ctx, "local", got.Items[0].ID); err != nil {
		t.Fatal(err)
	}
	in.Entries = ticked("d")
	if got, made, err = s.KeepPage(ctx, "local", in); err != nil || made != 1 || !got.Pages[0].ReadAt.Equal(later.ReadAt) {
		t.Errorf("kept again = %d %+v %v", made, got.Pages, err)
	}
	// A clock that says tomorrow is not believed.
	in.ReadAt = time.Now().Add(24 * time.Hour)
	if got, _, err = s.KeepPage(ctx, "local", in); err != nil || got.Pages[0].ReadAt.After(time.Now()) {
		t.Errorf("tomorrow = %+v %v", got.Pages, err)
	}
	if after := libraryOf(t, openStore(t, path), "local"); !reflect.DeepEqual(after, got) {
		t.Errorf("after a restart = %+v", after)
	}
}

func TestKeepPageChecksWhatItIsSentAndWritesNothingWhenItRefuses(t *testing.T) {
	s := openStore(t, filepath.Join(t.TempDir(), "db"))
	ctx := t.Context()
	s.limit, s.pageLimit = 3, 1
	now := time.Now()
	if _, _, err := s.KeepPage(ctx, "local", Keep{URL: mine, ReadAt: now, Entries: ticked("a")}); err != nil {
		t.Fatal(err)
	}
	before := libraryOf(t, s, "local")
	with := func(entry KeepEntry) Keep {
		return Keep{URL: mine, ReadAt: now, Entries: append(ticked("b"), entry)}
	}
	for name, tc := range map[string]struct {
		in   Keep
		want error
	}{
		"nothing ticked":        {Keep{URL: mine, ReadAt: now}, ErrInvalid},
		"no read":               {Keep{URL: mine, Entries: ticked("b")}, ErrInvalid},
		"too many":              {Keep{URL: mine, ReadAt: now, Entries: make([]KeepEntry, MaxKeep+1)}, ErrInvalid},
		"an unsafe page":        {Keep{URL: "http://127.0.0.1/", ReadAt: now, Entries: ticked("b")}, ErrUnsafeAddress},
		"an unsafe entry":       {with(KeepEntry{URL: "javascript:alert(1)"}), ErrUnsafeAddress},
		"an entry with a key":   {with(KeepEntry{URL: "https://example.com/?token=abc"}), ErrUnsafeAddress},
		"a private entry":       {with(KeepEntry{URL: "http://192.168.1.1/"}), ErrUnsafeAddress},
		"no link":               {with(KeepEntry{Title: "x"}), ErrUnsafeAddress},
		"too long a link":       {with(KeepEntry{URL: "https://example.com/" + strings.Repeat("a", MaxAddress)}), ErrInvalid},
		"too long a name":       {with(KeepEntry{URL: "https://example.com/x", Title: strings.Repeat("é", MaxTitle+1)}), ErrInvalid},
		"a line break in it":    {with(KeepEntry{URL: "https://example.com/x", Title: "a\nb"}), ErrInvalid},
		"more than would fit":   {Keep{URL: mine, ReadAt: now, Entries: ticked("a", "b", "c", "d")}, ErrLimit},
		"one page too many":     {Keep{URL: mine + "2", ReadAt: now, Entries: ticked("b")}, ErrPageLimit},
		"nobody (no owner) set": {Keep{}, ErrUnsafeAddress},
	} {
		_, made, err := s.KeepPage(ctx, "local", tc.in)
		if !errors.Is(err, tc.want) || made != 0 {
			t.Errorf("%s = %d %v", name, made, err)
		}
		var full *RoomError
		if errors.As(err, &full) != (tc.want == ErrLimit) || full != nil && full.Room != 2 {
			t.Errorf("%s says there is room for %+v", name, full)
		}
		if after := libraryOf(t, s, "local"); !reflect.DeepEqual(after, before) {
			t.Fatalf("%s wrote %+v", name, after)
		}
	}
	if _, _, err := s.KeepPage(ctx, "", Keep{URL: mine, ReadAt: now, Entries: ticked("b")}); !errors.Is(err, ErrUnavailable) {
		t.Errorf("without an owner = %v", err)
	}
	// What just fits does, and a full library still takes a Keep that adds nothing.
	for range 2 {
		if got, _, err := s.KeepPage(ctx, "local", Keep{URL: mine, ReadAt: now, Entries: ticked("a", "b", "c")}); err != nil || len(got.Items) != 3 {
			t.Errorf("what fits = %d %v", len(got.Items), err)
		}
	}
}

func TestPagesAreEachOwnersAndForgettingLeavesTheSaves(t *testing.T) {
	s := openStore(t, filepath.Join(t.TempDir(), "db"))
	ctx := t.Context()
	keep := Keep{URL: mine, ReadAt: time.Now(), Entries: ticked("a", "b")}
	got, _, err := s.KeepPage(ctx, "local", keep)
	if err != nil {
		t.Fatal(err)
	}
	id := got.Pages[0].ID
	if other := libraryOf(t, s, "other"); len(other.Items)+len(other.Pages) != 0 {
		t.Fatalf("another owner sees %+v", other)
	}
	if _, err := s.PageAddress(ctx, "other", id); !errors.Is(err, ErrPageNotFound) {
		t.Errorf("another owner reads it = %v", err)
	}
	if err := s.ForgetPage(ctx, "other", id); !errors.Is(err, ErrPageNotFound) {
		t.Errorf("another owner forgets it = %v", err)
	}
	if saved, err := s.SavedAmong(ctx, "other", []string{"https://example.com/a"}); err != nil || len(saved) != 0 {
		t.Errorf("another owner has %v %v", saved, err)
	}
	if saved, err := s.SavedAmong(ctx, "local", []string{"https://example.com/a", "https://example.com/A", "https://example.com/a/"}); err != nil || !reflect.DeepEqual(saved, map[string]bool{"https://example.com/a": true}) {
		t.Errorf("saved among = %v %v", saved, err)
	}
	if address, err := s.PageAddress(ctx, "local", id); err != nil || address != mine {
		t.Errorf("address = %q %v", address, err)
	}
	// The stored address is checked again, as Open checks a save's.
	if _, err := s.db.ExecContext(ctx, `UPDATE saved_pages SET url='http://127.0.0.1/'`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.PageAddress(ctx, "local", id); !errors.Is(err, ErrUnsafeAddress) {
		t.Errorf("an address that is no longer safe = %v", err)
	}
	if err := s.ForgetPage(ctx, "local", id); err != nil {
		t.Fatal(err)
	}
	if err := s.ForgetPage(ctx, "local", id); !errors.Is(err, ErrPageNotFound) {
		t.Errorf("forgotten twice = %v", err)
	}
	if after := libraryOf(t, s, "local"); len(after.Pages) != 0 || !reflect.DeepEqual(after.Items, got.Items) {
		t.Errorf("after Forget = %+v", after)
	}
}

func TestTwoWindowsKeepingTheSameListMakeEachSaveOnce(t *testing.T) {
	s := openStore(t, filepath.Join(t.TempDir(), "db"))
	keep := Keep{URL: mine, ReadAt: time.Now(), Entries: ticked("a", "b", "c", "d")}
	var wait sync.WaitGroup
	total := make(chan int, 6)
	for range 6 {
		wait.Go(func() {
			_, made, err := s.KeepPage(t.Context(), "local", keep)
			if err != nil {
				t.Error(err)
			}
			total <- made
		})
	}
	wait.Wait()
	close(total)
	sum := 0
	for made := range total {
		sum += made
	}
	if library := libraryOf(t, s, "local"); sum != 4 || shown(library.Items) != "A:made B:made C:made D:made" || len(library.Pages) != 1 {
		t.Errorf("%d made: %q, %d pages", sum, shown(library.Items), len(library.Pages))
	}
}

func TestEveryOtherWayOfSavingMarksItSaved(t *testing.T) {
	s := openStore(t, filepath.Join(t.TempDir(), "db"))
	ctx := t.Context()
	if _, _, err := s.KeepPage(ctx, "local", Keep{URL: mine, ReadAt: time.Now(), Entries: ticked("made")}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.Save(ctx, "local", Save{URL: "https://example.com/saved"}); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := s.CreatePlace(ctx, "local", PlaceSave{
		ID: "0b9c1f8e-1f0a-4a53-9d0e-2f6f5f0f7a11", Name: "Place", Destination: LinkRef{URL: "https://example.com/destination"}, Post: LinkRef{URL: "https://example.com/post"},
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.Import(ctx, "local", Import{ID: "1b9c1f8e-1f0a-4a53-9d0e-2f6f5f0f7a11", Lists: []string{"L"}, Rows: []ImportRow{
		{URL: "https://example.com/imported", Lists: []int{0}, Expect: &Outcome{Do: doLink}},
	}}); err != nil {
		t.Fatal(err)
	}
	// Saving what was made, by hand, does not change how it is marked.
	if item, created, err := s.Save(ctx, "local", Save{URL: "https://example.com/made"}); err != nil || created || item.Mark != MarkMade {
		t.Errorf("saved again = %+v %v %v", item, created, err)
	}
	for _, item := range libraryOf(t, s, "local").Items {
		if want := map[bool]Mark{true: MarkMade, false: MarkSaved}[strings.HasSuffix(item.URL, "/made")]; item.Mark != want {
			t.Errorf("%s is marked %s", item.URL, item.Mark)
		}
	}
}
