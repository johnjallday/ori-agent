package projectlibrary

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

// The Songs dialog's headings (home-songs-group 1.0): the server groups and
// counts the whole filtered list, one answer carries one heading's songs, and
// the grouping and the heading are part of the page cursor.

type yearSong struct {
	id     string
	saved  time.Time // zero: no save date
	status string
}

// The year fixture: five songs saved in 2026, two in 2025, one in 2024, one
// saved half an hour before 2026 began in UTC (already 2026 in Tokyo), and one
// with no save date. Times are absolute; no test reads the machine's zone.
var yearSongs = []yearSong{
	{id: "a1", saved: time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC), status: "active"},
	{id: "a2", saved: time.Date(2026, 10, 3, 12, 0, 0, 0, time.UTC)},
	{id: "a3", saved: time.Date(2026, 6, 14, 12, 0, 0, 0, time.UTC), status: "active"},
	{id: "a4", saved: time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)},
	{id: "a5", saved: time.Date(2026, 1, 2, 12, 0, 0, 0, time.UTC)},
	{id: "edge", saved: time.Date(2025, 12, 31, 23, 30, 0, 0, time.UTC)},
	{id: "b1", saved: time.Date(2025, 7, 4, 12, 0, 0, 0, time.UTC), status: "active"},
	{id: "b2", saved: time.Date(2025, 2, 9, 12, 0, 0, 0, time.UTC)},
	{id: "c1", saved: time.Date(2024, 5, 5, 12, 0, 0, 0, time.UTC)},
	{id: "nodate"},
}

func seedYearLibrary(t *testing.T) (*Store, Scope) {
	t.Helper()
	file, scope := libraryHome(t)
	s := NewStore(file)
	initializeLibrary(t, s, scope)
	now := time.Now().UTC()
	if _, _, err := s.mutate(scope, 1, operation{key: "year-fixture", action: "seed", digest: "fixture"},
		func(doc *Document) (string, error) {
			doc.Roots = append(doc.Roots, Root{ID: "songs", Path: t.TempDir(), FileIdentity: "songs", Revision: 1, ApprovedAt: now})
			doc.Scans = append(doc.Scans, Scan{ID: "listed", RootID: "songs", RootRevision: 1,
				RootDigest: strings.Repeat("0", 64), ResultDigest: strings.Repeat("0", 64),
				Status: "complete", StartedAt: now, FinishedAt: &now})
			for _, song := range yearSongs {
				observed := Observation{RootID: "songs", RelativeFolder: "Songs/" + song.id, FileIdentity: "folder:" + song.id,
					Format: "reaper", Alternates: []string{song.id + ".rpp"}, Availability: "available",
					ScanID: "listed", ScannedAt: now, FileModifiedAt: song.saved}
				fields := Fields{DisplayName: song.id}
				if song.status != "" {
					fields.Status, fields.Revision, fields.Source, fields.UpdatedAt = song.status, 1, "test_edit", now
				}
				doc.Entries = append(doc.Entries, Entry{ID: song.id, Revision: 1, Fields: fields, Observations: []Observation{observed}})
			}
			return "year-fixture", nil
		}); err != nil {
		t.Fatal(err)
	}
	return s, scope
}

func groupsOf(page SearchPage) string {
	var parts []string
	for _, group := range page.Groups {
		parts = append(parts, fmt.Sprintf("%s:%d", group.ID, group.Count))
	}
	return strings.Join(parts, ",")
}

func rowIDs(rows []SearchRow) []string {
	ids := make([]string, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.ID)
	}
	return ids
}

// byYear is the dialog's own read of the year headings, newest save first.
func byYear(extra Search) Search {
	extra.Group, extra.TimeZone = GroupYear, "UTC"
	if extra.Sort == "" {
		extra.Sort, extra.Direction = "last_saved", "desc"
	}
	return extra
}

func TestGroupedQuery_YearHeadingsCountTheWholeListNewestFirstWithNoDateLast(t *testing.T) {
	s, scope := seedYearLibrary(t)
	page, err := s.QueryFolderSections(scope, byYear(Search{PageSize: 2}))
	if err != nil {
		t.Fatal(err)
	}
	if got := groupsOf(page); got != "2026:5,2025:3,2024:1,none:1" {
		t.Fatalf("headings = %s", got)
	}
	sum := 0
	for _, group := range page.Groups {
		sum += group.Count
	}
	if page.Total != 10 || sum != page.Total {
		t.Fatalf("the counts must add up to the list's total: total %d, sum %d", page.Total, sum)
	}
	if page.Groups[0].Label != "2026" || page.Groups[3].Label != "" {
		t.Fatalf("a year is its own label and the last heading has none: %+v", page.Groups)
	}
	// With no heading named the answer is the newest year's songs, a page of
	// them, in the chosen order.
	if page.Group != GroupYear || page.Heading != "2026" || !slices.Equal(rowIDs(page.Rows), []string{"a1", "a2"}) || page.NextCursor == "" {
		t.Fatalf("first answer: group %q heading %q rows %v cursor %q", page.Group, page.Heading, rowIDs(page.Rows), page.NextCursor)
	}
}

func TestGroupedQuery_MoreInsideAHeadingKeepsTheSortAndEndsAtItsLastSong(t *testing.T) {
	s, scope := seedYearLibrary(t)
	for _, tc := range []struct {
		sort, direction string
		want            []string
	}{
		{"last_saved", "desc", []string{"a1", "a2", "a3", "a4", "a5"}},
		{"last_saved", "asc", []string{"a5", "a4", "a3", "a2", "a1"}},
		{"name", "desc", []string{"a5", "a4", "a3", "a2", "a1"}},
	} {
		query := byYear(Search{PageSize: 2, Sort: tc.sort, Direction: tc.direction, Heading: "2026"})
		var ids []string
		for pages := 0; ; pages++ {
			if pages > 5 {
				t.Fatal("the heading's cursor never ended")
			}
			page, err := s.QueryFolderSections(scope, query)
			if err != nil {
				t.Fatalf("%s %s page %d: %v", tc.sort, tc.direction, pages, err)
			}
			if page.Heading != "2026" || groupsOf(page) != "2026:5,2025:3,2024:1,none:1" {
				t.Fatalf("every answer names its heading and carries every count: %q %s", page.Heading, groupsOf(page))
			}
			ids = append(ids, rowIDs(page.Rows)...)
			if page.NextCursor == "" {
				break
			}
			query.Cursor = page.NextCursor
		}
		if !slices.Equal(ids, tc.want) {
			t.Fatalf("%s %s: %v, want %v", tc.sort, tc.direction, ids, tc.want)
		}
	}
	// The first answer's cursor (no heading named) continues its heading.
	first, err := s.QueryFolderSections(scope, byYear(Search{PageSize: 2}))
	if err != nil {
		t.Fatal(err)
	}
	next, err := s.QueryFolderSections(scope, byYear(Search{PageSize: 2, Heading: first.Heading, Cursor: first.NextCursor}))
	if err != nil || !slices.Equal(rowIDs(next.Rows), []string{"a3", "a4"}) {
		t.Fatalf("the first answer's cursor must continue its heading: %v %v", rowIDs(next.Rows), err)
	}
}

func TestGroupedQuery_ACursorFromAnotherGroupingHeadingZoneOrRevisionIsRefused(t *testing.T) {
	s, scope := seedYearLibrary(t)
	page, err := s.QueryFolderSections(scope, byYear(Search{PageSize: 2, Heading: "2026"}))
	if err != nil || page.NextCursor == "" {
		t.Fatalf("setup: %+v %v", page, err)
	}
	cursor := page.NextCursor
	stale := []Search{
		byYear(Search{PageSize: 2, Heading: "2025", Cursor: cursor}),
		byYear(Search{PageSize: 2, Cursor: cursor}),                          // no heading named
		{PageSize: 2, Sort: "last_saved", Direction: "desc", Cursor: cursor}, // not grouped
		{PageSize: 2, Sort: "last_saved", Direction: "desc", Group: GroupYear, TimeZone: "Asia/Tokyo", Heading: "2026", Cursor: cursor},
		byYear(Search{PageSize: 2, Heading: "2026", Status: "active", Cursor: cursor}),
	}
	for _, query := range stale {
		if _, err := s.QueryFolderSections(scope, query); !errors.Is(err, ErrConflict) {
			t.Fatalf("%+v: a page loaded under another query must be refused, got %v", query, err)
		}
	}
	// The flat list's cursor is refused under a grouping, too.
	flat, err := s.QueryFolderSections(scope, Search{PageSize: 2, Sort: "last_saved", Direction: "desc"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.QueryFolderSections(scope, byYear(Search{PageSize: 2, Heading: "2026", Cursor: flat.NextCursor})); !errors.Is(err, ErrConflict) {
		t.Fatalf("a flat cursor under a grouping: %v", err)
	}
	// Any change to the library makes the heading's cursor stale.
	doc, err := s.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.mutate(scope, doc.Revision, operation{key: "bump", action: "seed", digest: "bump"},
		func(*Document) (string, error) { return "bump", nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := s.QueryFolderSections(scope, byYear(Search{PageSize: 2, Heading: "2026", Cursor: cursor})); !errors.Is(err, ErrConflict) {
		t.Fatalf("a cursor from an older revision: %v", err)
	}
}

func TestGroupedQuery_ASongSitsUnderTheYearItsRowShowsInTheViewersZone(t *testing.T) {
	s, scope := seedYearLibrary(t)
	for _, tc := range []struct{ zone, groups, edge string }{
		{"UTC", "2026:5,2025:3,2024:1,none:1", "2025"},
		{"America/New_York", "2026:5,2025:3,2024:1,none:1", "2025"},
		{"Asia/Tokyo", "2026:6,2025:2,2024:1,none:1", "2026"},
		{"", "2026:5,2025:3,2024:1,none:1", "2025"}, // none sent: UTC
	} {
		query := Search{PageSize: 50, Sort: "last_saved", Direction: "desc", Group: GroupYear, TimeZone: tc.zone, Heading: tc.edge}
		page, err := s.QueryFolderSections(scope, query)
		if err != nil {
			t.Fatalf("%s: %v", tc.zone, err)
		}
		if groupsOf(page) != tc.groups || !slices.Contains(rowIDs(page.Rows), "edge") {
			t.Fatalf("%s: headings %s, %s holds %v", tc.zone, groupsOf(page), tc.edge, rowIDs(page.Rows))
		}
	}
}

func TestGroupedQuery_ASongToShowOpensItsHeadingThroughThePageThatShowsIt(t *testing.T) {
	s, scope := seedYearLibrary(t)
	page, err := s.QueryFolderSections(scope, byYear(Search{PageSize: 1, Song: "b2"}))
	if err != nil {
		t.Fatal(err)
	}
	// 2025 holds edge, b1, b2 newest first: the answer runs through b2's page.
	if page.Heading != "2025" || !slices.Equal(rowIDs(page.Rows), []string{"edge", "b1", "b2"}) || page.NextCursor != "" {
		t.Fatalf("heading %q rows %v cursor %q", page.Heading, rowIDs(page.Rows), page.NextCursor)
	}
	page, err = s.QueryFolderSections(scope, byYear(Search{PageSize: 2, Song: "a3"}))
	if err != nil || page.Heading != "2026" || !slices.Equal(rowIDs(page.Rows), []string{"a1", "a2", "a3", "a4"}) {
		t.Fatalf("a song on a later page: heading %q rows %v %v", page.Heading, rowIDs(page.Rows), err)
	}
	// Its cursor continues after the rows shown, with the heading named.
	next, err := s.QueryFolderSections(scope, byYear(Search{PageSize: 2, Heading: "2026", Cursor: page.NextCursor}))
	if err != nil || !slices.Equal(rowIDs(next.Rows), []string{"a5"}) {
		t.Fatalf("continue after a song's page: %v %v", rowIDs(next.Rows), err)
	}
	// A song the list does not hold (filtered out) leaves the first heading.
	page, err = s.QueryFolderSections(scope, byYear(Search{PageSize: 2, Song: "c1", Status: "active"}))
	if err != nil || page.Heading != "2026" || !slices.Equal(rowIDs(page.Rows), []string{"a1", "a3"}) {
		t.Fatalf("a song outside the filters: heading %q rows %v %v", page.Heading, rowIDs(page.Rows), err)
	}
}

func TestGroupedQuery_CountsFollowTheFiltersAndAHeadingWithNoSongsIsGone(t *testing.T) {
	s, scope := seedYearLibrary(t)
	page, err := s.QueryFolderSections(scope, byYear(Search{PageSize: 50, Status: "active"}))
	if err != nil {
		t.Fatal(err)
	}
	if groupsOf(page) != "2026:2,2025:1" || page.Total != 3 {
		t.Fatalf("filtered headings = %s, total %d", groupsOf(page), page.Total)
	}
	// A heading named that holds nothing now: every count, no rows, no heading.
	page, err = s.QueryFolderSections(scope, byYear(Search{PageSize: 50, Status: "active", Heading: "2024"}))
	if err != nil || page.Heading != "" || len(page.Rows) != 0 || page.NextCursor != "" || groupsOf(page) != "2026:2,2025:1" {
		t.Fatalf("a heading with no songs: %q %v %q %s %v", page.Heading, rowIDs(page.Rows), page.NextCursor, groupsOf(page), err)
	}
	// Nothing matches: no headings and no rows.
	page, err = s.QueryFolderSections(scope, byYear(Search{Text: "no such song"}))
	if err != nil || page.Total != 0 || len(page.Groups) != 0 || page.Heading != "" || page.Rows == nil || len(page.Rows) != 0 {
		t.Fatalf("nothing matches: %+v %v", page, err)
	}
}

func TestGroupedQuery_OnlyTheOwnersReadGroupsAndTheQueryIsChecked(t *testing.T) {
	s, scope := seedYearLibrary(t)
	// An agent's search (the manager's tool, the dashboard) has no grouping.
	if _, err := s.Query(scope, byYear(Search{})); !errors.Is(err, ErrConflict) {
		t.Fatalf("an agent read must refuse a grouping: %v", err)
	}
	page, err := s.Query(scope, Search{PageSize: 50})
	if err != nil || page.Group != "" || page.Groups != nil || page.Heading != "" {
		t.Fatalf("an ungrouped read carries no headings: %+v %v", page, err)
	}
	for _, query := range []Search{
		{Group: "collection"},
		{Heading: "2026"}, // a heading needs a grouping
		{Song: "a1"},      // so does a song to show
		{Group: GroupYear, Heading: "../2026"},
		{Group: GroupYear, TimeZone: "../../etc/passwd"},
		{Group: GroupYear, TimeZone: "Europe/Berlin; rm"},
	} {
		if _, err := s.QueryFolderSections(scope, query); !errors.Is(err, ErrConflict) {
			t.Fatalf("%+v: want a refusal, got %v", query, err)
		}
	}
	// "none" is no grouping; a well-formed zone this machine lacks reads in UTC.
	page, err = s.QueryFolderSections(scope, Search{Group: "none", PageSize: 50})
	if err != nil || page.Group != "" || len(page.Rows) != 10 {
		t.Fatalf("group none is the flat list: %+v %v", page, err)
	}
	page, err = s.QueryFolderSections(scope, byYear(Search{TimeZone: "Mars/Olympus_Mons", PageSize: 50}))
	if err != nil || groupsOf(page) != "2026:5,2025:3,2024:1,none:1" {
		t.Fatalf("an unknown zone reads in UTC: %s %v", groupsOf(page), err)
	}
}
