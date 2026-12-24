package savedlinks

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

func liked(at time.Time, names ...string) (likes []Like) {
	for _, entry := range ticked(names...) {
		likes = append(likes, Like{URL: entry.URL, Title: entry.Title, LikedAt: &at})
	}
	return likes
}

func TestKeepLikesLandsWholeNewestFirstAndChangesNoSaveThatExists(t *testing.T) {
	path := filepath.Join(t.TempDir(), "db")
	s := openStore(t, path)
	ctx := t.Context()
	if _, _, err := s.Save(ctx, "local", Save{URL: "https://example.com/b", Title: "mine already", Note: "n", Collection: "C"}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.KeepPage(ctx, "local", Keep{URL: mine, ReadAt: time.Now(), Entries: ticked("d")}); err != nil {
		t.Fatal(err)
	}
	before := libraryOf(t, s, "local")
	day := time.Date(2026, 3, 4, 5, 6, 7, 0, time.UTC)
	in := append(liked(day, "a", "b", "c", "d"), liked(day.Add(time.Hour), "a")...)
	got, made, err := s.KeepLikes(ctx, "local", in)
	if err != nil || made != 2 || shown(got.Items) != "A:liked C:liked D:made mine already:saved" {
		t.Fatalf("keep = %q, %d made, %v", shown(got.Items), made, err)
	}
	if !reflect.DeepEqual(got.Items[2:], before.Items) || !reflect.DeepEqual(got.Pages, before.Pages) {
		t.Errorf("what was there changed: %+v", got)
	}
	if first := got.Items[0]; first.LikedAt == nil || !first.LikedAt.Equal(day) || !first.CreatedAt.After(day) || first.Note != "" || first.Pinned {
		t.Errorf("the like = %+v", first)
	}
	again, made, err := s.KeepLikes(ctx, "local", in)
	if err != nil || made != 0 || !reflect.DeepEqual(again, got) {
		t.Errorf("the same Keep again = %d made, %v", made, err)
	}
	// Saving it by hand, or editing it, leaves a like a like, and its day.
	if item, created, err := s.Save(ctx, "local", Save{URL: "https://example.com/a"}); err != nil || created || item.Mark != MarkLiked || !item.LikedAt.Equal(day) {
		t.Errorf("saved again = %+v %v %v", item, created, err)
	}
	if item, err := s.Edit(ctx, "local", got.Items[0].ID, Edit{Title: "New name", Revision: 1}); err != nil || item.Mark != MarkLiked || !item.LikedAt.Equal(day) {
		t.Errorf("edited = %+v %v", item, err)
	}
	// Removed, the same file offers it again.
	if err := s.Remove(ctx, "local", got.Items[0].ID); err != nil {
		t.Fatal(err)
	}
	if got, made, err = s.KeepLikes(ctx, "local", in); err != nil || made != 1 || shown(got.Items[:1]) != "A:liked" {
		t.Errorf("kept again = %d %v", made, err)
	}
	if after := libraryOf(t, openStore(t, path), "local"); !reflect.DeepEqual(after, got) {
		t.Errorf("after a restart = %+v", after)
	}
	if other := libraryOf(t, s, "other"); len(other.Items) != 0 {
		t.Errorf("another owner sees %+v", other.Items)
	}
	if other, made, err := s.KeepLikes(ctx, "other", in); err != nil || made != 4 || len(other.Items) != 4 {
		t.Errorf("another owner keeps the same = %d %v", made, err)
	}
}

func TestADayThatCannotBeIsNotKeptAndTheLikeIs(t *testing.T) {
	s := openStore(t, filepath.Join(t.TempDir(), "db"))
	likes := append(liked(time.Now().Add(24*time.Hour), "tomorrow"), liked(time.Unix(0, 0), "never")...)
	likes = append(likes, liked(time.Date(-5, 1, 1, 0, 0, 0, 0, time.UTC), "before")...)
	likes = append(likes, Like{URL: "https://example.com/none", Title: "NONE"})
	got, made, err := s.KeepLikes(t.Context(), "local", likes)
	if err != nil || made != 4 {
		t.Fatal(made, err)
	}
	for _, item := range got.Items {
		if item.LikedAt != nil || item.Mark != MarkLiked {
			t.Errorf("%s = %v %s", item.Title, item.LikedAt, item.Mark)
		}
		if body, err := json.Marshal(item); err != nil || strings.Contains(string(body), "liked_at") {
			t.Errorf("an unknown day is sent: %s %v", body, err)
		}
	}
}

func TestKeepLikesChecksWhatItIsSentAndWritesNothingWhenItRefuses(t *testing.T) {
	s := openStore(t, filepath.Join(t.TempDir(), "db"))
	ctx := t.Context()
	s.limit = 3
	day := time.Now().Add(-time.Hour)
	if _, _, err := s.KeepLikes(ctx, "local", liked(day, "a")); err != nil {
		t.Fatal(err)
	}
	before := libraryOf(t, s, "local")
	with := func(like Like) []Like { return append(liked(day, "b"), like) }
	for name, tc := range map[string]struct {
		in   []Like
		want error
	}{
		"nothing ticked":      {nil, ErrInvalid},
		"too many":            {make([]Like, MaxLikes+1), ErrInvalid},
		"an unsafe link":      {with(Like{URL: "javascript:alert(1)"}), ErrUnsafeAddress},
		"a private link":      {with(Like{URL: "http://192.168.1.1/"}), ErrUnsafeAddress},
		"a link with a key":   {with(Like{URL: "https://example.com/?token=abc"}), ErrUnsafeAddress},
		"no link":             {with(Like{Title: "x"}), ErrUnsafeAddress},
		"too long a link":     {with(Like{URL: "https://example.com/" + strings.Repeat("a", MaxAddress)}), ErrInvalid},
		"too long a name":     {with(Like{URL: "https://example.com/x", Title: strings.Repeat("é", MaxTitle+1)}), ErrInvalid},
		"a line break in it":  {with(Like{URL: "https://example.com/x", Title: "a\nb"}), ErrInvalid},
		"more than would fit": {liked(day, "a", "b", "c", "d"), ErrLimit},
	} {
		_, made, err := s.KeepLikes(ctx, "local", tc.in)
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
	if _, _, err := s.KeepLikes(ctx, "", liked(day, "b")); !errors.Is(err, ErrUnavailable) {
		t.Errorf("without an owner = %v", err)
	}
	// What just fits does, and a full library still takes a Keep that adds nothing.
	for range 2 {
		if got, _, err := s.KeepLikes(ctx, "local", liked(day, "a", "b", "c")); err != nil || len(got.Items) != 3 {
			t.Errorf("what fits = %d %v", len(got.Items), err)
		}
	}
}

func TestAWriteThatFailsHalfwayKeepsNoLike(t *testing.T) {
	s := openStore(t, filepath.Join(t.TempDir(), "db"))
	ctx := t.Context()
	// The file's first like goes in last, so the others are in by then.
	if _, err := s.db.ExecContext(ctx, `CREATE TRIGGER fail BEFORE UPDATE OF liked_at_ms ON saved_links WHEN NEW.title='A' BEGIN SELECT RAISE(ABORT,'no'); END`); err != nil {
		t.Fatal(err)
	}
	if _, made, err := s.KeepLikes(ctx, "local", liked(time.Now().Add(-time.Hour), "a", "b", "c")); err == nil || made != 0 {
		t.Fatalf("a failing write = %d %v", made, err)
	}
	if library := libraryOf(t, s, "local"); len(library.Items) != 0 {
		t.Errorf("it left %q", shown(library.Items))
	}
}

func TestTwoWindowsKeepingAFullFileOfLikesMakeEachSaveOnce(t *testing.T) {
	s := openStore(t, filepath.Join(t.TempDir(), "db"))
	names := make([]string, MaxLikes)
	for i := range names {
		names[i] = fmt.Sprintf("post%d", i)
	}
	likes := liked(time.Now().Add(-time.Hour), names...)
	var wait sync.WaitGroup
	total := make(chan int, 2)
	for range 2 {
		wait.Go(func() {
			_, made, err := s.KeepLikes(t.Context(), "local", likes)
			if err != nil {
				t.Error(err)
			}
			total <- made
		})
	}
	wait.Wait()
	if a, b := <-total, <-total; a+b != MaxLikes || a*b != 0 {
		t.Errorf("%d and %d made", a, b)
	}
	if library := libraryOf(t, s, "local"); len(library.Items) != MaxLikes || library.Items[0].Title != "POST0" {
		t.Errorf("%d saves", len(library.Items))
	}
}

// The page must send nothing that Keep refuses, or one odd link would cost the
// person the whole Keep. Its own test reads the same cases.
func TestThePageAndTheStoreAgreeOnWhichLikedLinksAreKept(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("testdata", "like-links.json"))
	if err != nil {
		t.Fatal(err)
	}
	var cases [][2]any
	if err := json.Unmarshal(data, &cases); err != nil || len(cases) == 0 {
		t.Fatal(len(cases), err)
	}
	for _, tc := range cases {
		if _, err := CheckAddress(tc[0].(string)); (err == nil) != tc[1].(bool) {
			t.Errorf("%q = %v", tc[0], err)
		}
	}
}
