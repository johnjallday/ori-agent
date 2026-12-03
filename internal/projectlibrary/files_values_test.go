package projectlibrary

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// filesValuesFixture is a library of n songs under one root, each saved a
// minute apart with tempo 90+i, and the marks a Files read would hold for it:
// even songs are "not set up" (marked by entry ID), odd ones are "on the map"
// (linked to their own workspace).
func filesValuesFixture(n int, detailsOn bool) (FilesMarks, Document, *workspace.AssistantProgramState) {
	const homeID = "home"
	saved := time.Date(2026, time.November, 1, 12, 0, 0, 0, time.UTC)
	doc := Document{Roots: []Root{{ID: "root", Path: "/music"}}}
	marks := FilesMarks{Projects: map[string]string{}, Songs: map[string]string{}, Feeds: map[string]string{},
		Values: &FilesValues{Projects: map[string]RowValues{}, Songs: map[string]RowValues{}, Folders: map[string]map[string]time.Time{}}}
	for i := range n {
		entry := Entry{ID: fmt.Sprintf("entry-%03d", i), Observations: []Observation{{
			RootID: "root", RelativeFolder: fmt.Sprintf("Song %03d", i), Availability: "available",
			FileModifiedAt: saved.Add(-time.Duration(i) * time.Minute),
			Facts:          &ObservedFacts{SongFacts: SongFacts{TempoBPM: float64(90 + i%100), LengthSeconds: 221, TrackCount: 14}},
		}}}
		if i%2 == 0 {
			marks.Projects[fmt.Sprintf("stamp-%03d", i)] = entry.ID
		} else {
			song := fmt.Sprintf("song-%03d", i)
			entry.Link = &ExactLink{WorkspaceID: song, LinkID: workspace.AssistantProjectLinkID(homeID, song)}
			marks.Projects[fmt.Sprintf("stamp-%03d", i)] = "" // a linked entry is no setup target
			marks.Songs[song] = "ref-" + song
		}
		doc.Entries = append(doc.Entries, entry)
	}
	state := &workspace.AssistantProgramState{}
	if detailsOn {
		state.SongDetailsConsent = &workspace.SongDetailsConsent{GrantedAt: saved, Source: workspace.SongDetailsConsentLearnSongs}
	}
	return marks, doc, state
}

// home-song-tree PRD §7: a library of several hundred songs gets every marked
// row's values from the one marks read, keyed as the marks key their rows.
func TestFilesValuesCoverEveryMarkedSongOfALargeLibrary(t *testing.T) {
	const songs = 600
	marks, doc, state := filesValuesFixture(songs, true)
	started := time.Now()
	addFilesValues(marks, "home", doc, doc.KeptEntries(), state, map[string]string{"root": "feed"})
	elapsed := time.Since(started)
	if len(marks.Values.Projects) != songs/2 || len(marks.Values.Songs) != songs/2 {
		t.Fatalf("values for %d not-set-up and %d on-the-map songs, want %d each",
			len(marks.Values.Projects), len(marks.Values.Songs), songs/2)
	}
	first := marks.Values.Projects["entry-000"]
	if first.LastSavedAt == nil || !first.LastSavedAt.Equal(time.Date(2026, time.November, 1, 12, 0, 0, 0, time.UTC)) ||
		first.Facts == nil || first.Facts.TempoBPM != 90 || first.Facts.TrackCount != 14 {
		t.Fatalf("entry-000 = %+v", first)
	}
	if linked := marks.Values.Songs["song-001"]; linked.Facts == nil || linked.Facts.TempoBPM != 91 {
		t.Fatalf("song-001 = %+v", linked)
	}
	if elapsed > time.Second {
		t.Fatalf("600 songs took %v", elapsed)
	}
	t.Logf("%d songs: values in %v", songs, elapsed)
}

// R14 on the server: with the switch off the values carry the last save and no
// tempo, length or track count at all.
func TestFilesValuesLeaveTheNumbersOutWhileTheSwitchIsOff(t *testing.T) {
	marks, doc, state := filesValuesFixture(4, false)
	addFilesValues(marks, "home", doc, doc.KeptEntries(), state, map[string]string{"root": "feed"})
	encoded, err := json.Marshal(marks.Values)
	if err != nil {
		t.Fatal(err)
	}
	for _, word := range []string{"facts", "tempo", "length", "track"} {
		if strings.Contains(string(encoded), word) {
			t.Fatalf("switch off, values = %s", encoded)
		}
	}
	if marks.Values.Projects["entry-000"].LastSavedAt == nil || marks.Values.Songs["song-001"].LastSavedAt == nil {
		t.Fatalf("the last save is still shown: %s", encoded)
	}
}

// A value exists only for a key a mark already holds: no unmarked entry, no
// song the marks did not name, no link to another Home, and no song two
// entries claim. Unusable sources give no save.
func TestFilesValuesAreOnlyForMarkedRows(t *testing.T) {
	marks, doc, state := filesValuesFixture(6, true)
	delete(marks.Projects, "stamp-002")                                                           // entry-002 not on screen
	delete(marks.Songs, "song-003")                                                               // song-003 not on screen
	doc.Entries[5].Link.LinkID = workspace.AssistantProjectLinkID("another-home", "song-005")     // another Home's link
	doc.Entries[4].Observations[0].Availability = "unavailable"                                   // marked, but unusable
	doc.Entries = append(doc.Entries, Entry{ID: "twin", Link: &ExactLink{WorkspaceID: "song-001", // a second claim
		LinkID: workspace.AssistantProjectLinkID("home", "song-001")}, Observations: doc.Entries[1].Observations})
	addFilesValues(marks, "home", doc, doc.KeptEntries(), state, map[string]string{"root": "feed"})
	if _, ok := marks.Values.Projects["entry-002"]; ok {
		t.Fatal("an unmarked entry has values")
	}
	for _, song := range []string{"song-003", "song-005", "song-001"} {
		if _, ok := marks.Values.Songs[song]; ok {
			t.Fatalf("%s has values", song)
		}
	}
	if unusable, ok := marks.Values.Projects["entry-004"]; !ok || unusable.LastSavedAt != nil || unusable.Facts != nil {
		t.Fatalf("a marked song with no usable source = %+v, %v", unusable, ok)
	}
	if _, ok := marks.Values.Projects["entry-000"]; !ok {
		t.Fatal("a marked song lost its values")
	}
}

// A row carries what opening its song needs: the saved entry and the format of
// the file its save comes from.
func TestFilesValuesNameTheEntryAndFormatOfEachSong(t *testing.T) {
	marks, doc, state := filesValuesFixture(2, true)
	doc.Entries[1].Observations[0].Format = "reaper"
	addFilesValues(marks, "home", doc, doc.KeptEntries(), state, map[string]string{"root": "feed"})
	if got := marks.Values.Songs["song-001"]; got.EntryID != "entry-001" || got.Format != "reaper" {
		t.Fatalf("song-001 = %+v", got)
	}
	if got := marks.Values.Projects["entry-000"]; got.EntryID != "entry-000" {
		t.Fatalf("entry-000 = %+v", got)
	}
}

// R17: a folder is dated by the newest save among the songs inside it, at any
// depth, keyed by its path in its station's folder; a song's own folder and a
// song outside any station date nothing.
func TestFilesValuesDateEachFolderByItsNewestSong(t *testing.T) {
	marks, doc, state := filesValuesFixture(4, true)
	saved := func(i int) time.Time { return doc.Entries[i].Observations[0].FileModifiedAt.UTC() }
	doc.Entries[0].Observations[0].RelativeFolder = "Albums/Blue Hour/Song A" // newest
	doc.Entries[1].Observations[0].RelativeFolder = "Albums/Night Bus/Song B"
	doc.Entries[2].Observations[0].RelativeFolder = "Albums/Night Bus/Song C"
	doc.Entries[3].Observations[0].RootID = "elsewhere"
	doc.Roots = append(doc.Roots, Root{ID: "elsewhere", Path: "/other"})
	addFilesValues(marks, "home", doc, doc.KeptEntries(), state, map[string]string{"root": "feed"})
	folders := marks.Values.Folders["feed"]
	want := map[string]time.Time{"Albums": saved(0), "Albums/Blue Hour": saved(0), "Albums/Night Bus": saved(1)}
	if len(folders) != len(want) || len(marks.Values.Folders) != 1 {
		t.Fatalf("folders = %v", marks.Values.Folders)
	}
	for folder, at := range want {
		if !folders[folder].Equal(at) {
			t.Errorf("%s = %v, want %v", folder, folders[folder], at)
		}
	}
}

// A Home whose Files tab is not a declared tree gets exactly today's answer.
func TestFilesMarksWithoutATreeCarryNoValues(t *testing.T) {
	encoded, err := json.Marshal(FilesMarks{Projects: map[string]string{}, Songs: map[string]string{}, Feeds: map[string]string{}})
	if err != nil || string(encoded) != `{"projects":{},"songs":{},"feeds":{},"can_set_up":false}` {
		t.Fatalf("plain marks = %s, %v", encoded, err)
	}
}
