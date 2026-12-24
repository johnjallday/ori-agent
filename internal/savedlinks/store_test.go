package savedlinks

import (
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/johnjallday/ori-agent/internal/database"
)

const reel = "https://www.instagram.com/reel/C8abcDEFghi/?igsh=MzRl#t=3"

// both takes the links and places out of a library.
func both(library Library, err error) ([]Item, []Place, error) {
	return library.Items, library.Places, err
}

func openStore(t *testing.T, path string) *Store {
	t.Helper()
	db, err := database.Open(t.Context(), &database.Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return NewStore(db)
}

func newStore(t *testing.T) *Store { return openStore(t, filepath.Join(t.TempDir(), "ori.db")) }

func mustSave(t *testing.T, s *Store, owner string, in Save) Item {
	t.Helper()
	item, created, err := s.Save(t.Context(), owner, in)
	if err != nil || !created {
		t.Fatalf("Save = created %v, %v", created, err)
	}
	return item
}

func list(t *testing.T, s *Store, owner string) []Item {
	t.Helper()
	items, _, err := both(s.Library(t.Context(), owner))
	if err != nil {
		t.Fatal(err)
	}
	return items
}

func names(item Item) string {
	var out []string
	for _, c := range item.Collections {
		out = append(out, c.Name)
	}
	return strings.Join(out, ",")
}

func rows(t *testing.T, s *Store) (counts [3]int) {
	t.Helper()
	for i, table := range []string{"saved_links", "saved_link_collections", "saved_link_members"} {
		if err := s.db.QueryRowContext(t.Context(), "SELECT COUNT(*) FROM "+table).Scan(&counts[i]); err != nil {
			t.Fatal(err)
		}
	}
	return counts
}

func TestSaveKeepsExactValuesAcrossRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ori.db")
	s := openStore(t, path)
	saved := mustSave(t, s, "local", Save{URL: reel, Title: "  <b>Café</b> ", Note: "line one\r\n  line two", Collection: "Tokyo"})
	bare := mustSave(t, s, "local", Save{URL: "https://example.com/article"})
	if saved.URL != reel || saved.Title != "<b>Café</b>" || saved.Note != "line one\n  line two" || saved.Host != "www.instagram.com" || !saved.Openable {
		t.Fatalf("saved = %+v", saved)
	}
	if err := s.db.Close(); err != nil {
		t.Fatal(err)
	}
	if got, want := list(t, openStore(t, path), "local"), []Item{bare, saved}; !reflect.DeepEqual(got, want) {
		t.Fatalf("after restart = %+v; want %+v", got, want)
	}
}

func TestRepeatedSaveKeepsTheItemAndItsEdits(t *testing.T) {
	s := newStore(t)
	original := Save{URL: reel, Title: "First", Note: "why", Collection: "Food"}
	item := mustSave(t, s, "local", original)
	if _, err := s.Edit(t.Context(), "local", item.ID, Edit{Title: "Mine", Note: "edited", Revision: item.Revision}); err != nil {
		t.Fatal(err)
	}
	edited, err := s.AddCollection(t.Context(), "local", item.ID, "Tokyo")
	if err != nil {
		t.Fatal(err)
	}
	again, created, err := s.Save(t.Context(), "local", Save{URL: reel, Title: "First", Note: "why", Collection: "Another"})
	if err != nil || created || !reflect.DeepEqual(again, edited) {
		t.Fatalf("replay = %+v, %v, %v; want the edited item unchanged", again, created, err)
	}
	if got := rows(t, s); got != [3]int{1, 2, 2} {
		t.Fatalf("rows = %v", got)
	}
	// A different address is a different save, however similar.
	mustSave(t, s, "local", Save{URL: strings.TrimSuffix(reel, "#t=3")})
	mustSave(t, s, "local", Save{URL: strings.Replace(reel, "https", "http", 1)})
}

func TestConcurrentSavesAndCollectionsLeaveOneOfEach(t *testing.T) {
	s := newStore(t)
	var wg sync.WaitGroup
	var mu sync.Mutex
	made := 0
	for range 12 {
		wg.Go(func() {
			item, created, err := s.Save(t.Context(), "local", Save{URL: reel})
			if err != nil {
				t.Error(err)
				return
			}
			if _, err := s.AddCollection(t.Context(), "local", item.ID, "Tokyo"); err != nil {
				t.Error(err)
			}
			mu.Lock()
			defer mu.Unlock()
			if created {
				made++
			}
		})
	}
	wg.Wait()
	if got := rows(t, s); made != 1 || got != [3]int{1, 1, 1} {
		t.Fatalf("created %d, rows %v", made, got)
	}
}

func TestEditRefusesAStaleRevisionAndAcceptsARepeat(t *testing.T) {
	s := newStore(t)
	item := mustSave(t, s, "local", Save{URL: reel})
	first := Edit{Title: "A", Note: "one", Revision: item.Revision}
	if _, err := s.Edit(t.Context(), "local", item.ID, first); err != nil {
		t.Fatal(err)
	}
	if got, err := s.Edit(t.Context(), "local", item.ID, first); err != nil || got.Revision != 2 {
		t.Fatalf("repeat = %+v, %v", got, err)
	}
	current, err := s.Edit(t.Context(), "local", item.ID, Edit{Title: "B", Revision: item.Revision})
	if !errors.Is(err, ErrChanged) || current.Title != "A" || current.Note != "one" {
		t.Fatalf("stale edit = %+v, %v", current, err)
	}
	if got := list(t, s, "local")[0]; got.Title != "A" {
		t.Fatalf("stale edit wrote %+v", got)
	}
}

func TestAPinIsSetNotFlippedAndSurvivesARestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ori.db")
	s := openStore(t, path)
	ctx := t.Context()
	old := mustSave(t, s, "local", Save{URL: reel, Title: "Old", Collection: "Tokyo"})
	fresh := mustSave(t, s, "local", Save{URL: "https://example.com/new"})
	place, links := mustPlace(t, s, PlaceSave{Name: "P", Destination: LinkRef{URL: maps}, Post: LinkRef{LinkID: old.ID}})
	if old.Pinned || fresh.Pinned || links[0].Pinned || links[1].Pinned {
		t.Fatal("a new save is pinned")
	}
	want := old
	want.Pinned = true
	for range 2 {
		if got, err := s.SetPin(ctx, "local", old.ID, true); err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("SetPin = %+v, %v; want %+v", got, err, want)
		}
	}
	// Saving it again does not take the pin off, and its place shows it too.
	if got, created, err := s.Save(ctx, "local", Save{URL: reel}); err != nil || created || !got.Pinned {
		t.Fatalf("repeat = %+v, %v, %v", got, created, err)
	}
	if _, links, err := s.SetMark(ctx, "local", place.ID, "visited", true); err != nil || links[0].Pinned || !links[1].Pinned {
		t.Fatalf("links of the place = %+v, %v", links, err)
	}
	// An edit that was open before the pin is not refused, and keeps the pin.
	edited, err := s.Edit(ctx, "local", old.ID, Edit{Title: "Old", Note: "n", Revision: old.Revision})
	if err != nil || !edited.Pinned || edited.Revision != old.Revision+1 {
		t.Fatalf("edit after a pin = %+v, %v", edited, err)
	}
	if err := s.db.Close(); err != nil {
		t.Fatal(err)
	}
	s = openStore(t, path)
	// The library stays newest first. The page puts the pinned ones ahead.
	if got := list(t, s, "local"); len(got) != 3 || got[1].ID != fresh.ID || got[2].ID != old.ID ||
		got[0].Pinned || got[1].Pinned || !got[2].Pinned {
		t.Fatalf("after restart = %+v", got)
	}
	if got, err := s.SetPin(ctx, "local", old.ID, false); err != nil || got.Pinned || got.Revision != edited.Revision {
		t.Fatalf("pin off = %+v, %v", got, err)
	}
	if _, err := s.SetPin(ctx, "local", "missing", true); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a missing save = %v", err)
	}
}

func TestCollectionsAreReusedAndGoWithTheirLastLink(t *testing.T) {
	s := newStore(t)
	a := mustSave(t, s, "local", Save{URL: reel, Collection: "Tokyo"})
	b := mustSave(t, s, "local", Save{URL: "https://example.com/a", Collection: "ＴＯＫＹＯ "})
	if names(b) != "Tokyo" || a.Collections[0].ID != b.Collections[0].ID {
		t.Fatalf("collections = %+v, %+v", a.Collections, b.Collections)
	}
	for range 2 {
		got, err := s.AddCollection(t.Context(), "local", a.ID, "Food")
		if err != nil || names(got) != "Food,Tokyo" {
			t.Fatalf("AddCollection = %q, %v", names(got), err)
		}
	}
	if err := s.Remove(t.Context(), "local", a.ID); err != nil {
		t.Fatal(err)
	}
	if left := list(t, s, "local"); len(left) != 1 || left[0].ID != b.ID || names(left[0]) != "Tokyo" {
		t.Fatalf("left = %+v", left)
	}
	if got := rows(t, s); got != [3]int{1, 1, 1} {
		t.Fatalf("rows = %v", got)
	}
	if got, err := s.RemoveCollection(t.Context(), "local", b.ID, b.Collections[0].ID); err != nil || len(got.Collections) != 0 {
		t.Fatalf("RemoveCollection = %+v, %v", got, err)
	}
	if got := rows(t, s); got != [3]int{1, 0, 0} {
		t.Fatalf("rows = %v", got)
	}
	if err := s.Remove(t.Context(), "local", a.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second remove = %v", err)
	}
}

func TestRefusedChangesWriteNothing(t *testing.T) {
	s := newStore(t)
	for want, in := range map[error][]Save{
		ErrUnsafeAddress: {{URL: "javascript:alert(1)"}, {URL: "https://example.com/?token=x"}},
		ErrInvalid: {{URL: reel, Title: strings.Repeat("é", MaxTitle+1)}, {URL: reel, Note: strings.Repeat("n", MaxNote+1)},
			{URL: reel, Collection: strings.Repeat("c", MaxCollectionName+1)}, {URL: reel, Title: "a\nb"}, {URL: reel, Note: "\x00"}},
	} {
		for _, save := range in {
			if _, _, err := s.Save(t.Context(), "local", save); !errors.Is(err, want) {
				t.Errorf("Save = %v; want %v", err, want)
			}
		}
	}
	if got := rows(t, s); got != [3]int{} {
		t.Fatalf("rows = %v", got)
	}

	s.limit = 1
	item := mustSave(t, s, "local", Save{URL: reel})
	if _, _, err := s.Save(t.Context(), "local", Save{URL: "https://example.com/a", Collection: "New"}); !errors.Is(err, ErrLimit) {
		t.Fatalf("over the limit = %v", err)
	}
	if _, created, err := s.Save(t.Context(), "local", Save{URL: reel}); created || err != nil {
		t.Fatalf("a repeat at the limit = %v, %v", created, err)
	}
	for i := range MaxCollectionsPerLink {
		if _, err := s.AddCollection(t.Context(), "local", item.ID, fmt.Sprint("c", i)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.AddCollection(t.Context(), "local", item.ID, "one more"); !errors.Is(err, ErrLimit) {
		t.Fatalf("too many collections = %v", err)
	}
	if got := rows(t, s); got != [3]int{1, MaxCollectionsPerLink, MaxCollectionsPerLink} {
		t.Fatalf("rows = %v", got)
	}
	// A write that fails halfway leaves neither the link nor its collection.
	s.limit = MaxLinks
	if _, err := s.db.ExecContext(t.Context(), `CREATE TRIGGER broken BEFORE INSERT ON saved_link_members BEGIN SELECT RAISE(ABORT,'x'); END`); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.Save(t.Context(), "local", Save{URL: "https://example.com/a", Collection: "New"}); err == nil {
		t.Fatal("broken save succeeded")
	}
	if got := rows(t, s); got != [3]int{1, MaxCollectionsPerLink, MaxCollectionsPerLink} {
		t.Fatalf("rows after a failed save = %v", got)
	}
}

func TestOwnersCannotReachEachOther(t *testing.T) {
	s := newStore(t)
	mine := mustSave(t, s, "local", Save{URL: reel, Title: "Mine", Collection: "Tokyo"})
	theirs := mustSave(t, s, "other", Save{URL: reel, Title: "Theirs", Collection: "Tokyo"})
	if mine.ID == theirs.ID || mine.Collections[0].ID == theirs.Collections[0].ID {
		t.Fatal("owners share a row")
	}
	ctx := t.Context()
	_, edit := s.Edit(ctx, "other", mine.ID, Edit{Title: "x", Revision: 1})
	_, add := s.AddCollection(ctx, "other", mine.ID, "x")
	_, drop := s.RemoveCollection(ctx, "other", mine.ID, mine.Collections[0].ID)
	_, pin := s.SetPin(ctx, "other", mine.ID, true)
	_, open := s.Destination(ctx, "other", mine.ID)
	for name, err := range map[string]error{"edit": edit, "pin": pin, "add": add, "drop": drop, "open": open, "remove": s.Remove(ctx, "other", mine.ID)} {
		if !errors.Is(err, ErrNotFound) {
			t.Errorf("%s across owners = %v", name, err)
		}
	}
	if got := list(t, s, "local"); !reflect.DeepEqual(got, []Item{mine}) {
		t.Fatalf("mine = %+v", got)
	}
	if got := list(t, s, "other"); !reflect.DeepEqual(got, []Item{theirs}) {
		t.Fatalf("theirs = %+v", got)
	}
	if _, _, err := both(s.Library(ctx, "")); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("no owner = %v", err)
	}
	if _, _, err := s.Save(ctx, "", Save{URL: reel}); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("save without an owner = %v", err)
	}
}

func TestDestinationRechecksTheStoredAddress(t *testing.T) {
	s := newStore(t)
	item := mustSave(t, s, "local", Save{URL: reel})
	if got, err := s.Destination(t.Context(), "local", item.ID); err != nil || got != reel {
		t.Fatalf("Destination = %q, %v", got, err)
	}
	if _, err := s.db.ExecContext(t.Context(), `UPDATE saved_links SET url='javascript:alert(1)'`); err != nil {
		t.Fatal(err)
	}
	if got, err := s.Destination(t.Context(), "local", item.ID); !errors.Is(err, ErrUnsafeAddress) || got != "" {
		t.Fatalf("unsafe stored address = %q, %v", got, err)
	}
	if got := list(t, s, "local")[0]; got.Openable || got.Host != "" || got.URL != "javascript:alert(1)" {
		t.Fatalf("listed = %+v", got)
	}
}
