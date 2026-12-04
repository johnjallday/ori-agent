package projectlibrary

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

// Songs grouped by their folder (home-songs-group 2.0): one heading per folder
// Files nests songs under, told apart by place as Files tells them apart, in
// name order, and "Not in a folder" last for the songs Files lists outside any.

// The folder heading of every kept song is the group Files gives its row, for
// each state Files handles: a confirmed reading, the first folder above,
// a song in two linked folders, a disconnected folder, an unavailable song, a
// folder no station links, and a song loose in its linked folder.
func TestFolderHeadings_AreTheGroupsFilesNestsSongsUnder(t *testing.T) {
	doc, state, in := filesSongsFixture()
	now := time.Date(2026, time.November, 30, 12, 0, 0, 0, time.UTC)
	doc.Roots = append(doc.Roots, Root{ID: "second", Path: "/second"}, Root{ID: "ruled", Path: "/ruled"})
	in.feeds["second"] = feedPlace{workspaceID: "station-2", dirID: "anchor-2"}
	in.feeds["ruled"] = feedPlace{workspaceID: "station-3", dirID: "anchor-3"}
	doc.Readings = []FolderReading{{SchemaVersion: readingSchemaVersion, RootID: "ruled", Revision: 1,
		Rulings: []Ruling{{Branch: "Catalog", Verdict: VerdictKept, GroupLevel: 1, ConfirmedAt: now}}}}
	observe := func(root, rel string) Observation {
		return Observation{RootID: root, RelativeFolder: rel, Availability: "available", FileModifiedAt: now, ScannedAt: now}
	}
	doc.Entries = append(doc.Entries,
		Entry{ID: "other-album", Observations: []Observation{observe("second", "Albums/Other")}},
		Entry{ID: "ruled-deep", Observations: []Observation{observe("ruled", "Catalog/Live/Night/Take 2")}},
		Entry{ID: "ruled-top", Observations: []Observation{observe("ruled", "Catalog/Loose")}},
		Entry{ID: "two-places", Observations: []Observation{observe("music", "Albums/Both"), observe("second", "Albums/Both")}},
	)
	rows := filesSongRowsFrom(doc, state, in)
	roots := map[string]Root{}
	for _, root := range doc.Roots {
		roots[root.ID] = root
	}
	index := doc.readingIndex()
	for _, entry := range doc.KeptEntries() {
		files := songByID(rows, entry.ID).group
		heading := sourceSection(folderHeadingSource(entry, roots, nil, ""), roots, index)
		switch {
		case files == nil && heading == nil:
		case files == nil || heading == nil || files.ID != heading.ID:
			t.Errorf("%s: Files nests it under %+v, the heading is %+v", entry.ID, files, heading)
		}
	}
	headingOf := func(id string) *FolderSection {
		entry, _ := entryByID(doc, id)
		return sourceSection(folderHeadingSource(entry, roots, nil, ""), roots, index)
	}
	for id, want := range map[string]string{"ruled-deep": "Live", "away": "Older", "unplugged": "Albums"} {
		if heading := headingOf(id); heading == nil || heading.Label != want {
			t.Errorf("%s heading = %+v, want %s", id, heading, want)
		}
	}
	for _, id := range []string{"single", "ruled-top", "two-places"} {
		if heading := headingOf(id); heading != nil {
			t.Errorf("%s has a heading %+v; Files lists it outside any folder", id, heading)
		}
	}
}

type folderSong struct {
	id, root, folder string
	daysAgo          int
}

// Two linked folders: "Album One" and "Album Two" under a confirmed reading in
// "main", an "Album One" of its own in "side" (one name, another place), a
// first-folder group "Demos" in "side", two loose songs and one in both roots.
var folderSongs = []folderSong{
	{"one-a", "main", "Albums/Album One/One A", 1},
	{"one-b", "main", "Albums/Album One/One B", 2},
	{"one-c", "main", "Albums/Album One/Deluxe/One C", 3},
	{"two-a", "main", "Albums/Album Two/Two A", 4},
	{"two-b", "main", "Albums/Album Two/Two B", 5},
	{"side-a", "side", "Album One/Side A", 6},
	{"demo-1", "side", "Demos/Demo 1", 7},
	{"demo-2", "side", "Demos/Demo 2", 8},
	{"loose-1", "main", "Loose One", 9},
	{"loose-2", "side", "Loose Two", 10},
}

func seedFolderLibrary(t *testing.T) (*Store, Scope) {
	t.Helper()
	file, scope := libraryHome(t)
	s := NewStore(file)
	initializeLibrary(t, s, scope)
	now := time.Date(2026, time.December, 1, 12, 0, 0, 0, time.UTC)
	if _, _, err := s.mutate(scope, 1, operation{key: "folder-fixture", action: "seed", digest: "fixture"},
		func(doc *Document) (string, error) {
			for _, root := range []string{"main", "side"} {
				doc.Roots = append(doc.Roots, Root{ID: root, Path: t.TempDir() + "/" + strings.ToUpper(root[:1]) + root[1:], FileIdentity: root, Revision: 1, ApprovedAt: now})
				doc.Scans = append(doc.Scans, Scan{ID: "scan-" + root, RootID: root, RootRevision: 1,
					RootDigest: strings.Repeat("0", 64), ResultDigest: strings.Repeat("0", 64),
					Status: "complete", StartedAt: now, FinishedAt: &now})
			}
			doc.Readings = []FolderReading{{SchemaVersion: readingSchemaVersion, RootID: "main", Revision: 1,
				Rulings: []Ruling{{Branch: "Albums", Verdict: VerdictKept, GroupLevel: 1, ConfirmedAt: now}}}}
			observe := func(root, folder string, daysAgo int) Observation {
				return Observation{RootID: root, RelativeFolder: folder, FileIdentity: root + ":" + folder, Format: "reaper",
					Alternates: []string{"song.rpp"}, Availability: "available", ScanID: "scan-" + root, ScannedAt: now,
					FileModifiedAt: now.Add(-time.Duration(daysAgo) * 24 * time.Hour)}
			}
			for _, song := range folderSongs {
				doc.Entries = append(doc.Entries, Entry{ID: song.id, Revision: 1, Fields: Fields{DisplayName: song.id},
					Observations: []Observation{observe(song.root, song.folder, song.daysAgo)}})
			}
			doc.Entries = append(doc.Entries, Entry{ID: "both", Revision: 1, Fields: Fields{DisplayName: "both"},
				Observations: []Observation{observe("main", "Albums/Album Two/Both", 11), observe("side", "Demos/Both", 11)}})
			return "folder-fixture", nil
		}); err != nil {
		t.Fatal(err)
	}
	return s, scope
}

func folderGroupsOf(page SearchPage) string {
	var parts []string
	for _, group := range page.Groups {
		label := group.Label
		if group.ID == HeadingNone {
			label = "none"
		}
		if group.SharedName {
			label += "@" + group.FolderLabel
		}
		parts = append(parts, fmt.Sprintf("%s:%d", label, group.Count))
	}
	return strings.Join(parts, ",")
}

func byFolder(extra Search) Search {
	extra.Group = GroupFolder
	if extra.Sort == "" {
		extra.Sort, extra.Direction = "last_saved", "desc"
	}
	return extra
}

func TestGroupedQuery_FolderHeadingsInNameOrderToldApartByPlace(t *testing.T) {
	s, scope := seedFolderLibrary(t)
	page, err := s.QueryFolderSections(scope, byFolder(Search{PageSize: 50}))
	if err != nil {
		t.Fatal(err)
	}
	// Two "Album One" folders in two places are two headings, each naming its
	// linked folder; the song in both roots and the loose songs are last.
	if got := folderGroupsOf(page); got != "Album One@Main:3,Album One@Side:1,Album Two:2,Demos:2,none:3" {
		t.Fatalf("folder headings = %s", got)
	}
	if page.Total != 11 || page.Group != GroupFolder || page.Heading != page.Groups[0].ID {
		t.Fatalf("total %d group %q heading %q", page.Total, page.Group, page.Heading)
	}
	if got := strings.Join(rowIDs(page.Rows), ","); got != "one-a,one-b,one-c" {
		t.Fatalf("the first heading's songs, newest first: %s", got)
	}
	for _, group := range page.Groups {
		if group.ID != HeadingNone && (len(group.ID) != 64 || strings.Contains(group.ID, "/")) {
			t.Fatalf("a heading's ID is opaque, never a path: %+v", group)
		}
		if strings.Contains(group.Label, "/") || strings.Contains(group.FolderLabel, "/") {
			t.Fatalf("no path is sent: %+v", group)
		}
	}
	none, err := s.QueryFolderSections(scope, byFolder(Search{PageSize: 50, Heading: HeadingNone, Sort: "name", Direction: "asc"}))
	if err != nil || strings.Join(rowIDs(none.Rows), ",") != "both,loose-1,loose-2" {
		t.Fatalf("not in a folder: %v %v", rowIDs(none.Rows), err)
	}
	// A root filter shows the song seen in both under that root's folder.
	filtered, err := s.QueryFolderSections(scope, byFolder(Search{PageSize: 50, RootID: "side"}))
	if err != nil || folderGroupsOf(filtered) != "Album One:1,Demos:3,none:1" {
		t.Fatalf("within one linked folder: %s %v", folderGroupsOf(filtered), err)
	}
}

func TestGroupedQuery_FolderPagingAndAStaleCursor(t *testing.T) {
	s, scope := seedFolderLibrary(t)
	first, err := s.QueryFolderSections(scope, byFolder(Search{PageSize: 2}))
	if err != nil || first.NextCursor == "" {
		t.Fatalf("first: %+v %v", first, err)
	}
	next, err := s.QueryFolderSections(scope, byFolder(Search{PageSize: 2, Heading: first.Heading, Cursor: first.NextCursor}))
	if err != nil || strings.Join(rowIDs(next.Rows), ",") != "one-c" || next.NextCursor != "" {
		t.Fatalf("more inside the folder: %v %q %v", rowIDs(next.Rows), next.NextCursor, err)
	}
	// The same heading's cursor under the year grouping is another query.
	if _, err := s.QueryFolderSections(scope, Search{PageSize: 2, Sort: "last_saved", Direction: "desc", Group: GroupYear, Heading: first.Heading, Cursor: first.NextCursor}); err == nil {
		t.Fatal("a folder cursor was accepted under the year grouping")
	}
	// A song to show opens its folder.
	shown, err := s.QueryFolderSections(scope, byFolder(Search{PageSize: 1, Song: "demo-2"}))
	if err != nil || shown.Groups[3].ID != shown.Heading || strings.Join(rowIDs(shown.Rows), ",") != "demo-1,demo-2" {
		t.Fatalf("a song to show: %q %v %v", shown.Heading, rowIDs(shown.Rows), err)
	}
	// The time zone means nothing to folders and never splits their cursors.
	zoned, err := s.QueryFolderSections(scope, byFolder(Search{PageSize: 2, TimeZone: "Asia/Tokyo", Heading: first.Heading, Cursor: first.NextCursor}))
	if err != nil || len(zoned.Rows) != 1 {
		t.Fatalf("a zone sent with folders: %v %v", rowIDs(zoned.Rows), err)
	}
}

// A disconnected linked folder's songs keep the folder they were seen in, as
// Files keeps them; a Home whose reading was never confirmed groups by the
// first folder above each song.
func TestGroupedQuery_FolderHeadingsForADisconnectedFolderAndNoReading(t *testing.T) {
	s, scope := seedFolderLibrary(t)
	doc, err := s.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.mutate(scope, doc.Revision, operation{key: "disconnect", action: "seed", digest: "disconnect"},
		func(current *Document) (string, error) {
			current.Readings = nil
			gone := time.Date(2026, time.December, 2, 0, 0, 0, 0, time.UTC)
			for i := range current.Roots {
				if current.Roots[i].ID == "side" {
					current.Roots[i].RevokedAt = &gone
				}
			}
			return "disconnect", nil
		}); err != nil {
		t.Fatal(err)
	}
	page, err := s.QueryFolderSections(scope, byFolder(Search{PageSize: 50}))
	if err != nil {
		t.Fatal(err)
	}
	// No reading: "Albums" is the first folder above every main song. "side" is
	// disconnected: its songs keep "Album One" and "Demos"; "both" has one
	// usable source left, in main.
	if got := folderGroupsOf(page); got != "Album One:1,Albums:6,Demos:2,none:2" {
		t.Fatalf("folder headings = %s", got)
	}
}
