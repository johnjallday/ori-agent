package projectlibrary

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// filesSongsFixture is a Home's library with one fed folder ("music", the
// station's anchor), one folder disconnected from the library ("gone") and one
// the Home knows that no station anchors ("loose"), plus the shelf's own
// projection with a fake for the one thing it reads from the workspace store:
// whether a link checks out.
func filesSongsFixture() (Document, *workspace.AssistantProgramState, filesSongInputs) {
	saved := time.Date(2026, time.November, 30, 12, 0, 0, 0, time.UTC)
	revoked := saved.Add(time.Hour)
	observe := func(root, rel, availability string, minutes int, tempo float64) Observation {
		return Observation{RootID: root, RelativeFolder: rel, Availability: availability, Format: "fmt",
			FileModifiedAt: saved.Add(-time.Duration(minutes) * time.Minute), ScannedAt: saved,
			Facts: &ObservedFacts{SongFacts: SongFacts{TempoBPM: tempo, LengthSeconds: 200, TrackCount: 8}}}
	}
	link := func(ws string) *ExactLink {
		return &ExactLink{WorkspaceID: ws, LinkID: workspace.AssistantProjectLinkID("home", ws), Revision: 1}
	}
	doc := Document{Revision: 7, Roots: []Root{{ID: "music", Path: "/music"}, {ID: "gone", Path: "/gone", RevokedAt: &revoked}, {ID: "loose", Path: "/loose"}},
		Entries: []Entry{
			{ID: "album-1", Observations: []Observation{observe("music", "Albums/Album-1", "available", 1, 124)}},
			{ID: "album-2", Link: link("ws-album-2"), Observations: []Observation{observe("music", "Albums/Album-2", "available", 2, 98)}},
			{ID: "single", Observations: []Observation{observe("music", "Single", "available", 3, 0)}},
			{ID: "unplugged", Observations: []Observation{observe("music", "Albums/Unplugged", "unavailable", 4, 140)}},
			{ID: "away", Link: link("ws-away"), Observations: []Observation{observe("gone", "Older/Away", "available", 5, 88)}},
			{ID: "elsewhere", Observations: []Observation{observe("loose", "Elsewhere", "available", 6, 100)}},
			{ID: "twin-a", Link: link("ws-twin"), Observations: []Observation{observe("music", "Twins/A", "available", 7, 90)}},
			{ID: "twin-b", Link: link("ws-twin"), Observations: []Observation{observe("music", "Twins/B", "available", 8, 91)}},
		}}
	state := &workspace.AssistantProgramState{
		LinkedProjectIDs:   []string{"ws-album-2", "ws-away", "ws-twin"},
		SongDetailsConsent: &workspace.SongDetailsConsent{GrantedAt: saved, Source: workspace.SongDetailsConsentLearnSongs},
	}
	in := filesSongInputs{
		feeds:    map[string]feedPlace{"music": {workspaceID: "station", dirID: "anchor-ref"}},
		songDirs: map[string]string{"ws-album-2": "song-ref-2", "ws-away": "song-ref-away", "ws-twin": "song-ref-twin"},
	}
	in.shelf = func(entry Entry, roots map[string]Root, inactive map[string]bool) SearchRow {
		row := (&Store{}).projectSearchRow(Scope{HomeID: "home"}, Entry{ID: entry.ID, Observations: entry.Observations, Fields: entry.Fields}, roots, nil, inactive, true)
		if entry.Link != nil {
			row.Connection = "connected"
		}
		return row
	}
	return doc, state, in
}

func songByID(rows []filesSongRow, id string) filesSongRow {
	for _, row := range rows {
		if row.song.EntryID == id {
			return row
		}
	}
	return filesSongRow{}
}

// A1 to A3, A5, A10 to A12: every kept song has one row with its name, group,
// numbers and state. An available song names the place Files lists it from:
// its own linked folder once set up, else its station's link and its folder
// relative to it. No row carries an absolute path.
func TestFilesSongRows_OneRowPerKeptSongWithItsPlaceAndState(t *testing.T) {
	doc, state, in := filesSongsFixture()
	rows := filesSongRowsFrom(doc, state, in)
	if len(rows) != len(doc.Entries) {
		t.Fatalf("%d rows for %d songs", len(rows), len(doc.Entries))
	}
	notSetUp := songByID(rows, "album-1")
	if notSetUp.song.Name != "Album-1" || notSetUp.song.Connection != "catalog_only" || notSetUp.song.State != SongAvailable ||
		*notSetUp.song.Place != (FilesSongPlace{WorkspaceID: "station", DirID: "anchor-ref", Path: "Albums/Album-1"}) ||
		notSetUp.group == nil || notSetUp.group.Label != "Albums" {
		t.Fatalf("not set up = %+v %+v %+v", notSetUp.song, notSetUp.song.Place, notSetUp.group)
	}
	if facts := notSetUp.song.Values.Facts; facts == nil || facts.TempoBPM != 124 || notSetUp.song.Values.LastSavedAt == nil || notSetUp.song.Values.EntryID != "album-1" {
		t.Fatalf("numbers = %+v", notSetUp.song.Values)
	}
	setUp := songByID(rows, "album-2")
	if setUp.song.WorkspaceID != "ws-album-2" || setUp.song.State != SongAvailable ||
		*setUp.song.Place != (FilesSongPlace{WorkspaceID: "ws-album-2", DirID: "song-ref-2"}) || setUp.song.Values.Facts.TempoBPM != 98 {
		t.Fatalf("set up = %+v %+v", setUp.song, setUp.song.Place)
	}
	if single := songByID(rows, "single"); single.group != nil || single.song.State != SongAvailable {
		t.Fatalf("a song directly in the linked folder has a group: %+v", single.group)
	}
	for id, want := range map[string]string{"unplugged": SongUnavailable, "away": SongNotConnected, "elsewhere": SongNotBrowsable} {
		row := songByID(rows, id)
		if row.song.State != want || row.song.Place != nil {
			t.Errorf("%s = %s with place %+v, want %s and none", id, row.song.State, row.song.Place, want)
		}
		if row.song.Values.LastSavedAt == nil || row.song.Values.Facts == nil {
			t.Errorf("%s lost its saved numbers: %+v", id, row.song.Values)
		}
	}
	if away := songByID(rows, "away"); away.song.WorkspaceID != "ws-away" || away.group == nil || away.group.Label != "Older" {
		t.Fatalf("an away song lost its workspace or group: %+v %+v", away.song, away.group)
	}
	encoded, err := json.Marshal(rows[0].song)
	if err != nil || strings.Contains(string(encoded), "/music") {
		t.Fatalf("absolute path in a row: %s %v", encoded, err)
	}
}

// A11, A12 and PRD section 7 constraint 3: a folder no station links any more
// leaves its songs listed with their numbers, "not linked for browsing"; when a
// station links the same folder again (the root was never disconnected, so a
// rescan keeps each song's record) the same rows return to normal, one each.
// A disconnected folder's songs stay "not connected" until reconnected; that a
// reconnection after Disconnect folder makes new records is the library's own
// behaviour, outside this read (findings, settle first 3.0).
func TestFilesSongRows_AFolderLinkedAgainReturnsTheSameRows(t *testing.T) {
	doc, state, in := filesSongsFixture()
	before := filesSongRowsFrom(doc, state, in)
	in.feeds = map[string]feedPlace{}
	away := filesSongRowsFrom(doc, state, in)
	if row := songByID(away, "album-1"); row.song.State != SongNotBrowsable || row.song.Values.Facts == nil {
		t.Fatalf("unlinked station = %+v", row.song)
	}
	if row := songByID(away, "album-2"); row.song.State != SongAvailable || row.song.Place.DirID != "song-ref-2" {
		t.Fatalf("a set-up song keeps its own link: %+v", row.song)
	}
	_, _, again := filesSongsFixture()
	after := filesSongRowsFrom(doc, state, again)
	if len(after) != len(before) {
		t.Fatalf("%d rows after linking again, %d before", len(after), len(before))
	}
	for i := range before {
		if before[i].song.EntryID != after[i].song.EntryID || before[i].song.State != after[i].song.State {
			t.Fatalf("row %d: %+v, then %+v", i, before[i].song, after[i].song)
		}
	}
	if row := songByID(after, "away"); row.song.State != SongNotConnected {
		t.Fatalf("a disconnected folder's song = %s", row.song.State)
	}
}

// A song workspace two saved songs claim: both are listed, neither has values.
func TestFilesSongRows_TwoSongsClaimingOneWorkspaceShowNoValues(t *testing.T) {
	doc, state, in := filesSongsFixture()
	rows := filesSongRowsFrom(doc, state, in)
	for _, id := range []string{"twin-a", "twin-b"} {
		row := songByID(rows, id)
		if !row.song.Claimed || row.song.Values.LastSavedAt != nil || row.song.Values.Facts != nil || row.song.Values.EntryID != id {
			t.Fatalf("%s = %+v", id, row.song)
		}
	}
}

// The numbers follow the Home's song-details switch, and a station whose
// folder is not there now makes its songs unavailable without reading them.
func TestFilesSongRows_SwitchOffAndMissingStation(t *testing.T) {
	doc, state, in := filesSongsFixture()
	state.SongDetailsConsent = nil
	in.feeds["music"] = feedPlace{workspaceID: "station", dirID: "anchor-ref", missing: true}
	rows := filesSongRowsFrom(doc, state, in)
	row := songByID(rows, "album-1")
	if row.song.Values.Facts != nil || row.song.Values.LastSavedAt == nil {
		t.Fatalf("switch off = %+v", row.song.Values)
	}
	if row.song.State != SongUnavailable || row.song.Place != nil {
		t.Fatalf("missing station = %s %+v", row.song.State, row.song.Place)
	}
}

// A4: groups are the shelf's; two groups of one name in different linked
// folders stay two, each saying so; a group counts its songs and is dated by
// the newest; the top level holds the groups and the songs without one.
func TestFilesSongLevel_GroupsAndTheTopLevel(t *testing.T) {
	doc, state, in := filesSongsFixture()
	doc.Roots = append(doc.Roots, Root{ID: "second", Path: "/second"})
	in.feeds["second"] = feedPlace{workspaceID: "station-2", dirID: "anchor-2"}
	doc.Entries = append(doc.Entries, Entry{ID: "other-album", Observations: []Observation{{RootID: "second", RelativeFolder: "Albums/Other", Availability: "available"}}})
	rows := filesSongRowsFrom(doc, state, in)
	top := filesSongLevel(rows, "")
	var groups []FilesSongGroup
	var loose []string
	for _, item := range top {
		if item.Group != nil {
			groups = append(groups, *item.Group)
		} else {
			loose = append(loose, item.Song.EntryID)
		}
	}
	shared := 0
	for _, group := range groups {
		if group.Label == "Albums" {
			shared++
			if !group.SharedName || group.FolderLabel == "" {
				t.Fatalf("two Albums groups do not say which folder: %+v", group)
			}
		}
	}
	if shared != 2 || len(groups) != 4 {
		t.Fatalf("groups = %+v", groups)
	}
	if strings.Join(loose, ",") != "single,elsewhere" {
		t.Fatalf("songs without a group = %v", loose)
	}
	var albums FilesSongGroup
	for _, group := range groups {
		if group.Label == "Albums" && group.FolderLabel == "music" {
			albums = group
		}
	}
	if albums.Songs != 3 || albums.LastSavedAt == nil || !albums.LastSavedAt.Equal(*songByID(rows, "album-1").song.Values.LastSavedAt) {
		t.Fatalf("Albums = %+v", albums)
	}
	inside := filesSongLevel(rows, albums.ID)
	if len(inside) != 3 || inside[0].Song == nil {
		t.Fatalf("inside Albums = %+v", inside)
	}
	if missing := filesSongLevel(rows, "no-such-group"); len(missing) != 0 {
		t.Fatalf("an unknown group lists %d songs", len(missing))
	}
}

func songOrder(items []filesSongItem) string {
	names := make([]string, len(items))
	for i, item := range items {
		names[i] = item.name
	}
	return strings.Join(names, ",")
}

// A9: the sort applies as a declared tree sorts a folder: numeric names, rows
// with no value after those with one in name order in both directions, equal
// values in name order; a group sorts by its newest save and has no sheet value.
func TestSortFilesSongItems_LikeAFolderOfTheTree(t *testing.T) {
	at := func(minutes int) *time.Time {
		t := time.Date(2026, time.December, 1, 0, minutes, 0, 0, time.UTC)
		return &t
	}
	items := []filesSongItem{
		{FilesSongItem: FilesSongItem{Song: &FilesSong{}}, name: "Song 10", id: "a", saved: at(3), facts: &SongFacts{TempoBPM: 120}},
		{FilesSongItem: FilesSongItem{Song: &FilesSong{}}, name: "song 9", id: "b", saved: at(1), facts: &SongFacts{TempoBPM: 90}},
		{FilesSongItem: FilesSongItem{Song: &FilesSong{}}, name: "Blank", id: "c"},
		{FilesSongItem: FilesSongItem{Group: &FilesSongGroup{}}, name: "Albums", id: "g", saved: at(2)},
		{FilesSongItem: FilesSongItem{Song: &FilesSong{}}, name: "Same", id: "d", facts: &SongFacts{TempoBPM: 90}},
	}
	for _, c := range []struct{ column, direction, want string }{
		{"name", "asc", "Albums,Blank,Same,song 9,Song 10"},
		{"name", "desc", "Song 10,song 9,Same,Blank,Albums"},
		{"last_saved", "desc", "Song 10,Albums,song 9,Blank,Same"},
		{"last_saved", "asc", "song 9,Albums,Song 10,Blank,Same"},
		{"tempo_bpm", "asc", "Same,song 9,Song 10,Albums,Blank"},
		{"tempo_bpm", "desc", "Song 10,Same,song 9,Albums,Blank"},
	} {
		sorted := append([]filesSongItem(nil), items...)
		sortFilesSongItems(sorted, c.column, c.direction)
		if got := songOrder(sorted); got != c.want {
			t.Errorf("%s %s = %s, want %s", c.column, c.direction, got, c.want)
		}
	}
}

// Bounded reads: a level of 1,000 songs comes 100 at a time; the cursor
// continues exactly where the page ended, and one from another revision or
// sort is refused rather than skipping or repeating a song.
func TestFilesSongsPageOf_PagesAThousandSongs(t *testing.T) {
	items := make([]filesSongItem, 1000)
	for i := range items {
		items[i] = filesSongItem{FilesSongItem: FilesSongItem{Song: &FilesSong{EntryID: fmt.Sprintf("e%04d", i)}}, name: fmt.Sprintf("Song %04d", i), id: fmt.Sprintf("e%04d", i)}
	}
	query := FilesSongsQuery{Sort: "name", Direction: "asc"}
	seen := map[string]bool{}
	pages := 0
	for {
		page, err := filesSongsPageOf(items, query, 3)
		if err != nil {
			t.Fatal(err)
		}
		pages++
		if len(page.Items) > filesSongsPageSize || page.Total != 1000 {
			t.Fatalf("page of %d, total %d", len(page.Items), page.Total)
		}
		for _, item := range page.Items {
			if seen[item.Song.EntryID] {
				t.Fatalf("%s twice", item.Song.EntryID)
			}
			seen[item.Song.EntryID] = true
		}
		if page.NextCursor == "" {
			break
		}
		query.Cursor = page.NextCursor
	}
	if pages != 10 || len(seen) != 1000 {
		t.Fatalf("%d pages, %d songs", pages, len(seen))
	}
	first, _ := filesSongsPageOf(items, FilesSongsQuery{Sort: "name", Direction: "asc"}, 3)
	for name, retry := range map[string]func() error{
		"another revision": func() error {
			_, err := filesSongsPageOf(items, FilesSongsQuery{Sort: "name", Direction: "asc", Cursor: first.NextCursor}, 4)
			return err
		},
		"another sort": func() error {
			_, err := filesSongsPageOf(items, FilesSongsQuery{Sort: "last_saved", Direction: "asc", Cursor: first.NextCursor}, 3)
			return err
		},
		"a changed list": func() error {
			_, err := filesSongsPageOf(items[1:], FilesSongsQuery{Sort: "name", Direction: "asc", Cursor: first.NextCursor}, 3)
			return err
		},
		"not a cursor": func() error {
			_, err := filesSongsPageOf(items, FilesSongsQuery{Sort: "name", Direction: "asc", Cursor: "%%%"}, 3)
			return err
		},
	} {
		if err := retry(); err != ErrConflict {
			t.Errorf("%s: %v, want a conflict", name, err)
		}
	}
}

// A3: a kept song whose last scan missed its folder still marks that folder,
// so a songs-first Home leaves it out of "Other folders"; the mark is never a
// setup target and never replaces another song's mark at the same folder.
func TestAddFilesProjects_MarksAnUnavailableSongsFolderWithoutASetupTarget(t *testing.T) {
	root := Root{ID: "root", FileIdentity: "1:1"}
	observe := func(rel, identity, availability string) []Observation {
		return []Observation{{RootID: "root", RelativeFolder: rel, FileIdentity: identity, Availability: availability}}
	}
	entries := []Entry{
		{ID: "missed", Observations: observe("Albums/Album-3", "1:3", "unavailable")},
		{ID: "here", Observations: observe("Albums/Album-1", "1:2", "available")},
		{ID: "stale-copy", Observations: observe("Albums/Album-1", "1:2", "unavailable")},
	}
	marks := map[string]string{}
	addFilesProjects(marks, "station", "anchor", root, entries)
	missed := directoryid.ListingStamp("station", "anchor", "Albums/Album-3", "1:1", "1:3")
	here := directoryid.ListingStamp("station", "anchor", "Albums/Album-1", "1:1", "1:2")
	if value, ok := marks[missed]; !ok || value != "" {
		t.Fatalf("the missed song's folder = %q, %v", value, ok)
	}
	if marks[here] != "here" || len(marks) != 2 {
		t.Fatalf("marks = %v", marks)
	}
}

func TestNaturalCompare(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want int
	}{
		{"Song 9", "Song 10", -1}, {"song 010", "Song 10", 0}, {"Album-2", "album-1", 1}, {"A", "A 1", -1}, {"", "", 0}, {"Ä", "B", 1},
	} {
		if got := naturalCompare(c.a, c.b); got != c.want {
			t.Errorf("naturalCompare(%q, %q) = %d, want %d", c.a, c.b, got, c.want)
		}
	}
}
