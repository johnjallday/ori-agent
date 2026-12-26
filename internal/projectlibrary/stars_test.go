package projectlibrary

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func starLibrary(t *testing.T, count int) (*Store, Scope) {
	t.Helper()
	songs := []roundSong{}
	for i := range count {
		songs = append(songs, roundSong{fmt.Sprintf("song %02d", i), fmt.Sprintf("Songs/%02d", i), i})
	}
	return seedRoundLibrary(t, songs)
}

func starPage(t *testing.T, s *Store, scope Scope, q Search) SearchPage {
	t.Helper()
	q.Stars = true
	page, err := s.QueryFolderSections(scope, q)
	if err != nil {
		t.Fatal(err)
	}
	return page
}

func starIDs(page SearchPage) string {
	ids := []string{}
	for _, row := range page.Rows {
		ids = append(ids, row.ID)
	}
	return strings.Join(ids, ",")
}

func setStars(t *testing.T, s *Store, scope Scope, starred bool, ids ...string) {
	t.Helper()
	for _, id := range ids {
		if err := s.SetStar(scope, id, starred); err != nil {
			t.Fatalf("%s: %v", id, err)
		}
	}
}

func TestSetStar_IsAValueThatChangesNothingElse(t *testing.T) {
	s, scope := starLibrary(t, 3)
	before, err := s.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	setStars(t, s, scope, true, "song 01", "song 01")
	starred, _ := s.Read(scope)
	at := catalogEntry(starred, "song 01").StarredAt
	if at == nil || starred.Revision != before.Revision || len(starred.Operations) != len(before.Operations) {
		t.Fatalf("star moved the library: %+v", starred)
	}
	setStars(t, s, scope, true, "song 01")
	again, _ := s.Read(scope)
	if !catalogEntry(again, "song 01").StarredAt.Equal(*at) {
		t.Fatal("a repeated star reordered the shortlist")
	}
	setStars(t, s, scope, false, "song 01", "song 01")
	after, _ := s.Read(scope)
	a, _ := json.Marshal(before)
	b, _ := json.Marshal(after)
	if string(a) != string(b) {
		t.Fatal("star and unstar left something behind")
	}
	for _, id := range []string{"", "song 99", "SONG 01"} {
		if err := s.SetStar(scope, id, true); err == nil {
			t.Fatalf("starred %q", id)
		}
	}
	foreign := scope
	foreign.OwnerUserID = "someone-else"
	if err := s.SetStar(foreign, "song 01", true); err == nil {
		t.Fatal("foreign owner starred a song")
	}
	s.WithProviderEvidence(func(Scope, *workspace.Workspace) bool { return false })
	if err := s.SetStar(scope, "song 01", true); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("starred without its provider: %v", err)
	}
}

// A review to forget a song and a request for its tags stay good over a star.
func TestSetStar_MakesNoOpenReviewStale(t *testing.T) {
	s, scope := starLibrary(t, 1)
	read := func() (string, [32]byte) {
		doc, err := s.Read(scope)
		if err != nil {
			t.Fatal(err)
		}
		state := &workspace.AssistantProgramState{ProjectLibraryInactiveRoots: []string{doc.Roots[0].ID}}
		_, digest, err := forgetImpact(doc, state, "song 00")
		if err != nil {
			t.Fatal(err)
		}
		return digest, tagSongStamp(catalogEntry(doc, "song 00"))
	}
	digest, stamp := read()
	setStars(t, s, scope, true, "song 00")
	if d, st := read(); d != digest || st != stamp {
		t.Fatalf("a star changed the review (%v) or the tag request (%v)", d != digest, st != stamp)
	}
	if tagSongStamp(nil) == stamp {
		t.Fatal("a missing song has the stamp of a real one")
	}
}

func TestShortlist_PagesSearchesAndGroupsWhileStarsChange(t *testing.T) {
	s, scope := starLibrary(t, 7)
	setStars(t, s, scope, true, "song 00", "song 02", "song 03", "song 05", "song 06")
	first := starPage(t, s, scope, Search{View: "shortlist", PageSize: 2})
	if starIDs(first) != "song 00,song 02" || first.Total != 5 || *first.Shortlist != 5 || first.NextCursor == "" {
		t.Fatalf("first page %+v", first)
	}
	// Unstarring the page's own last song leaves its place in the list.
	setStars(t, s, scope, false, "song 02")
	next := starPage(t, s, scope, Search{View: "shortlist", PageSize: 2, Cursor: first.NextCursor})
	if starIDs(next) != "song 03,song 05" || next.Total != 4 {
		t.Fatalf("next page %+v", next)
	}
	// Any other cursor still names a song of its list.
	if _, err := s.QueryFolderSections(scope, Search{Stars: true, View: "archived", PageSize: 2, Cursor: first.NextCursor}); !errors.Is(err, ErrConflict) {
		t.Fatalf("a cursor moved to another view: %v", err)
	}
	if page := starPage(t, s, scope, Search{View: "shortlist", Text: "05"}); starIDs(page) != "song 05" || *page.Shortlist != 4 {
		t.Fatalf("search %+v", page)
	}
	grouped := starPage(t, s, scope, Search{View: "shortlist", Group: GroupYear, TimeZone: "UTC", PageSize: 2, Sort: "name"})
	if grouped.Total != 4 || len(grouped.Groups) == 0 || !grouped.Rows[0].Starred {
		t.Fatalf("grouped %+v", grouped)
	}
	all := starPage(t, s, scope, Search{PageSize: 50})
	stars := 0
	for _, row := range all.Rows {
		if !row.CanStar {
			t.Fatalf("%s cannot be starred", row.ID)
		}
		if row.Starred {
			stars++
		}
	}
	if len(all.Rows) != 7 || stars != 4 {
		t.Fatalf("all songs: %d rows, %d stars", len(all.Rows), stars)
	}
}

func TestShortlist_NoOtherReaderLearnsOfAStar(t *testing.T) {
	s, scope := starLibrary(t, 2)
	setStars(t, s, scope, true, "song 00")
	for name, read := range map[string]func(Scope, Search) (SearchPage, error){"agent": s.Query, "labels": s.QueryLabels} {
		if _, err := read(scope, Search{View: "shortlist", Stars: true}); !errors.Is(err, ErrConflict) {
			t.Errorf("%s listed the shortlist: %v", name, err)
		}
		page, err := read(scope, Search{Stars: true})
		encoded, _ := json.Marshal(page)
		if err != nil || strings.Contains(string(encoded), "star") || page.Shortlist != nil {
			t.Errorf("%s was told of a star: %s %v", name, encoded, err)
		}
	}
	if _, err := s.QueryFolderSections(scope, Search{View: "shortlist"}); !errors.Is(err, ErrConflict) {
		t.Errorf("a Base with no shortlist listed one: %v", err)
	}
	detail, err := s.Detail(scope, "song 00")
	encoded, _ := json.Marshal(detail)
	if err != nil || strings.Contains(string(encoded), "star") {
		t.Errorf("detail told of a star: %s %v", encoded, err)
	}
}

// A star outlives its source. Only a folder that is still linked, or the
// song's own connected workspace, keeps it on the shortlist.
func TestShortlist_DropsSongsBackedOnlyByAnUnlinkedFolder(t *testing.T) {
	s, scope := starLibrary(t, 3)
	setStars(t, s, scope, true, "song 00", "song 01", "song 02")
	change := func(fn func(*Document)) {
		t.Helper()
		doc, err := s.Read(scope)
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := s.mutate(scope, doc.Revision, operation{key: newID(), action: "fixture", digest: "fixture"},
			func(doc *Document) (string, error) { fn(doc); return "fixture", nil }); err != nil {
			t.Fatal(err)
		}
	}
	change(func(doc *Document) {
		// "song 01" is also listed by a second, overlapping folder.
		other := doc.Roots[0]
		other.ID, other.Path, other.FileIdentity = "nested", "/Music/Songs", "nested"
		doc.Roots = append(doc.Roots, other)
		entry := catalogEntry(*doc, "song 01")
		second := entry.Observations[0]
		second.RootID, second.RelativeFolder = "nested", "01"
		entry.Observations = append(entry.Observations, second)
		revoked := roundNow
		doc.Roots[0].RevokedAt = &revoked
	})
	page := starPage(t, s, scope, Search{View: "shortlist"})
	if starIDs(page) != "song 01" || *page.Shortlist != 1 {
		t.Fatalf("after the unlink: %s %d", starIDs(page), *page.Shortlist)
	}
	overview, err := s.HomeOverview(scope, nil, false)
	if err != nil || overview.Shortlist.Total != 1 || overview.Shortlist.Projects[0].ID != "song 01" || overview.Total != 3 || overview.Listed != 1 {
		t.Fatalf("overview %+v %v", overview, err)
	}
	all := starPage(t, s, scope, Search{})
	if i := slices.IndexFunc(all.Rows, func(r SearchRow) bool { return r.ID == "song 00" }); !all.Rows[i].Starred || all.Rows[i].CanStar {
		t.Fatalf("history row %+v", all.Rows[i])
	}
	// The song chooser asks for current songs, so history never fills its page.
	if page := starPage(t, s, scope, Search{View: "current", PageSize: 1}); starIDs(page) != "song 01" || page.Total != 1 {
		t.Fatalf("current songs: %s of %d", starIDs(page), page.Total)
	}
	if _, err := s.Query(scope, Search{View: "current", Stars: true}); !errors.Is(err, ErrConflict) {
		t.Fatalf("an agent asked for current songs: %v", err)
	}
	if err := s.SetStar(scope, "song 00", true); !errors.Is(err, ErrNotCurrent) {
		t.Fatalf("starred through an unlinked folder: %v", err)
	}
	setStars(t, s, scope, false, "song 00") // Its star may still be taken off.
	change(func(doc *Document) { doc.Roots[0].RevokedAt = nil })
	if page := starPage(t, s, scope, Search{View: "shortlist"}); starIDs(page) != "song 01,song 02" {
		t.Fatalf("after linking again: %s", starIDs(page))
	}
}

func TestOverviewShortlist_NewestFiveAndConnectedSongs(t *testing.T) {
	at := roundNow
	doc := Document{Roots: []Root{{ID: "gone", Path: "/Music", RevokedAt: &at}}}
	for i := range 7 {
		starred := at.Add(time.Duration(i) * time.Minute)
		doc.Entries = append(doc.Entries, Entry{ID: fmt.Sprint(i), StarredAt: &starred, Fields: Fields{DisplayName: fmt.Sprint(i)},
			Observations: []Observation{{RootID: "gone"}}})
	}
	view := homeOverview(doc, &workspace.AssistantProgramState{}, nil, false, func(entry Entry, _ map[string]Root, _ map[string]bool, _ bool) SearchRow {
		row := SearchRow{ID: entry.ID, Name: entry.ID, Connection: "connected"}
		if entry.ID == "6" {
			row.Connection = "needs_review"
		}
		return row
	})
	ids := ""
	for _, project := range view.Shortlist.Projects {
		ids += project.ID
	}
	if view.Shortlist.Total != 6 || ids != "54321" {
		t.Fatalf("shortlist %d %s", view.Shortlist.Total, ids)
	}
}

func TestStarredAt_RefusesAZeroTimeAndIsNamedByASplit(t *testing.T) {
	s, scope := starLibrary(t, 1)
	setStars(t, s, scope, true, "song 00")
	doc, _ := s.Read(scope)
	if dropped := droppedOnSplit(doc, doc.Entries[0], ""); !slices.ContainsFunc(dropped, func(d SplitDrop) bool { return d.Field == "star" }) {
		t.Fatalf("split hid the star: %+v", dropped)
	}
	doc.Entries[0].StarredAt = &time.Time{}
	if doc.valid(scope) {
		t.Fatal("zero star time accepted")
	}
}
