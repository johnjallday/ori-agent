package projectlibrary

import (
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"
)

// The tagging round (home-songs-tagging): batches drawn by the server from
// every song the Home keeps, saved by one per-song press of the tag write.

type roundSong struct {
	id, folder string
	daysAgo    int
}

// The acceptance demo's library: six songs in Album One (saved most
// recently), eleven in Sketches (the three saved earliest include "ambient
// sketch 4" and "ambient sketch 5"), and three in no folder saved a year
// before all the others.
func roundSongs() []roundSong {
	songs := []roundSong{}
	for i := 1; i <= 6; i++ {
		songs = append(songs, roundSong{fmt.Sprintf("album %d", i), "Album One/album " + fmt.Sprint(i), i})
	}
	for i := 1; i <= 8; i++ {
		songs = append(songs, roundSong{fmt.Sprintf("sketch %d", i), "Sketches/sketch " + fmt.Sprint(i), 10 + i})
	}
	songs = append(songs,
		roundSong{"ambient sketch 4", "Sketches/ambient sketch 4", 19},
		roundSong{"ambient sketch 5", "Sketches/ambient sketch 5", 20},
		roundSong{"old sketch", "Sketches/old sketch", 21},
		roundSong{"loose a", "loose a", 400},
		roundSong{"loose b", "loose b", 401},
		roundSong{"loose c", "loose c", 402},
	)
	return songs
}

var roundNow = time.Date(2026, time.December, 1, 12, 0, 0, 0, time.UTC)

func seedRoundLibrary(t testing.TB, songs []roundSong) (*Store, Scope) {
	t.Helper()
	file, scope := libraryHome(t)
	s := NewStore(file)
	initializeLibrary(t, s, scope)
	if _, _, err := s.mutate(scope, 1, operation{key: "round-fixture", action: "seed", digest: "fixture"},
		func(doc *Document) (string, error) {
			doc.Roots = append(doc.Roots, Root{ID: "music", Path: "/Music", FileIdentity: "music", Revision: 1, ApprovedAt: roundNow})
			doc.Scans = append(doc.Scans, Scan{ID: "scan-music", RootID: "music", RootRevision: 1,
				RootDigest: strings.Repeat("0", 64), ResultDigest: strings.Repeat("0", 64),
				Status: "complete", StartedAt: roundNow, FinishedAt: &roundNow})
			for _, song := range songs {
				doc.Entries = append(doc.Entries, Entry{ID: song.id, Revision: 1, Fields: Fields{DisplayName: song.id},
					Observations: []Observation{{RootID: "music", RelativeFolder: song.folder, FileIdentity: "music:" + song.folder,
						Format: "reaper", Alternates: []string{"song.rpp"}, Availability: "available", ScanID: "scan-music",
						ScannedAt: roundNow, FileModifiedAt: roundNow.Add(-time.Duration(song.daysAgo) * 24 * time.Hour)}}})
			}
			return "round-fixture", nil
		}); err != nil {
		t.Fatal(err)
	}
	return s, scope
}

func roundOf(t testing.TB, s *Store, scope Scope) TagRound {
	t.Helper()
	round, err := s.TagRound(scope, "tags", "UTC", time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	return round
}

func batchIDs(round TagRound) string {
	if round.Batch == nil {
		return ""
	}
	ids := []string{}
	for _, row := range round.Batch.Rows {
		ids = append(ids, row.ID)
	}
	return strings.Join(ids, ",")
}

// batchSave is a round's press: each song its own tags (none: passed).
func batchSave(round TagRound, tags map[string][]string) []BulkFieldsEntry {
	entries := []BulkFieldsEntry{}
	for _, row := range round.Batch.Rows {
		entry := BulkFieldsEntry{EntryID: row.ID, IfFieldsRevision: row.FieldsRevision}
		if own := tags[row.ID]; len(own) > 0 {
			entry.Tags = &TagsPatch{ID: "tags", Add: own}
		} else {
			pass := true
			entry.Pass = &pass
		}
		entries = append(entries, entry)
	}
	return entries
}

func TestTagRound_BatchesByFolderNewestFirstFromEverySongKept(t *testing.T) {
	s, scope := seedRoundLibrary(t, roundSongs())
	round := roundOf(t, s, scope)
	if round.Left != 20 || round.Passed != 0 || round.Batch == nil || round.Batch.By != TagBatchFolder ||
		round.Batch.Label != "Album One" || round.Batch.Left != 6 || round.Batch.FolderLabel != "" {
		t.Fatalf("first round: %+v", round)
	}
	if got := batchIDs(round); got != "album 1,album 2,album 3,album 4,album 5,album 6" {
		t.Fatalf("Album One newest first: %s", got)
	}
	// Five ambient and one interlude, in one press.
	tags := map[string][]string{}
	for _, row := range round.Batch.Rows {
		tags[row.ID] = []string{"ambient"}
	}
	tags["album 6"] = []string{"interlude"}
	result, err := s.CommitBulkFields(scope, batchSave(round, tags), FieldsPatch{}, "round-1", "owner")
	if err != nil || len(result.Updated) != 6 || len(result.Skipped) != 0 {
		t.Fatalf("save: %+v %v", result, err)
	}
	next := roundOf(t, s, scope)
	if next.Left != 14 || next.Batch.Label != "Sketches" || next.Batch.Left != 11 || len(next.Batch.Rows) != TagRoundBatch {
		t.Fatalf("after the save: %+v", next)
	}
	if got := batchIDs(next); !strings.HasPrefix(got, "sketch 1,sketch 2") || strings.Contains(got, "ambient") {
		t.Fatalf("Sketches' newest eight: %s", got)
	}
	if uses := next.Tags; len(uses) != 2 || uses[0] != (TagUse{Value: "ambient", Count: 5}) || uses[1] != (TagUse{Value: "interlude", Count: 1}) {
		t.Fatalf("tags in use: %+v", uses)
	}
	// Skip: the eight are passed and the last three of the folder follow.
	skip := batchSave(next, nil)
	if _, err := s.CommitBulkFields(scope, skip, FieldsPatch{}, "round-2", "owner"); err != nil {
		t.Fatal(err)
	}
	third := roundOf(t, s, scope)
	if third.Left != 6 || third.Passed != 8 || batchIDs(third) != "ambient sketch 4,ambient sketch 5,old sketch" || third.Batch.Left != 3 {
		t.Fatalf("after the skip: %+v", third)
	}
	// Two tagged, one left without a tag in a saved batch: passed too.
	if _, err := s.CommitBulkFields(scope, batchSave(third, map[string][]string{
		"ambient sketch 4": {"ambient"}, "ambient sketch 5": {"ambient"}}), FieldsPatch{}, "round-3", "owner"); err != nil {
		t.Fatal(err)
	}
	fourth := roundOf(t, s, scope)
	if fourth.Left != 3 || fourth.Passed != 9 || fourth.Batch.By != TagBatchYear || fourth.Batch.Label != "2025" ||
		batchIDs(fourth) != "loose a,loose b,loose c" {
		t.Fatalf("songs in no folder by the year saved: %+v", fourth)
	}
	// The list also counts the nine passed songs.
	page, err := s.QueryFolderSections(scope, Search{PageSize: 50, TagsField: "tags"})
	if err != nil || page.Untagged != 12 {
		t.Fatalf("untagged on the list: %d %v", page.Untagged, err)
	}
	passed := 0
	for _, row := range page.Rows {
		if row.TagsPassed {
			passed++
		}
	}
	if passed != 9 {
		t.Fatalf("passed rows = %d", passed)
	}
}

// A new sitting draws one ordered queue across folders. Passing an old pass
// moves it to the back, but not out of the count or back into this sitting.
func TestTagRound_OldPassesCountAndFollowFreshSongs(t *testing.T) {
	s, scope := seedRoundLibrary(t, []roundSong{{"a", "A/a", 1}, {"b", "A/b", 2}, {"c", "B/c", 3}, {"d", "B/d", 4}})
	now := roundNow
	s.now = func() time.Time { return now }
	press := func(entries []BulkFieldsEntry, key string) BulkFieldsResult {
		t.Helper()
		result, err := s.CommitBulkFields(scope, entries, FieldsPatch{}, key, "owner")
		if err != nil || len(result.Skipped) != 0 {
			t.Fatalf("%s: %+v %v", key, result, err)
		}
		return result
	}
	yes, no := true, false
	for _, id := range []string{"d", "b", "c"} {
		press([]BulkFieldsEntry{{EntryID: id, Pass: &yes}}, "first-"+id)
		now = now.Add(time.Second)
	}
	start := now
	check := func(want string, left, passed int) TagRound {
		t.Helper()
		round, err := s.TagRound(scope, "tags", "UTC", start)
		if err != nil || batchIDs(round) != want || round.Left != left || round.Passed != passed {
			t.Fatalf("want %q, %d left + %d passed, got %q, %d + %d: %v", want, left, passed, batchIDs(round), round.Left, round.Passed, err)
		}
		page, err := s.QueryFolderSections(scope, Search{TagsField: "tags", PageSize: 1})
		if err != nil || page.Untagged != left+passed {
			t.Fatalf("whole-list count %d: %v", page.Untagged, err)
		}
		return round
	}
	round := check("a", 4, 0)
	press(batchSave(round, map[string][]string{"a": {"beat"}}), "tag-fresh")
	round = check("d", 3, 0) // not c from the same folder, nor b from the newest folder
	skip := batchSave(round, nil)
	undo := press(skip, "re-pass").Updated[0].UndoPass
	check("b", 2, 1) // a pass exactly at the sitting boundary counts as done
	now = now.Add(time.Second)
	if !press(skip, "re-pass").Replay {
		t.Fatal("skip was not replayed")
	}
	press([]BulkFieldsEntry{{EntryID: "d", Pass: &no, UndoPass: undo}}, "undo-re-pass")
	round = check("d", 3, 0) // the original timestamp, not a never-passed song
	press(batchSave(round, nil), "re-pass-again")
	stale, err := s.CommitBulkFields(scope, []BulkFieldsEntry{{EntryID: "d", Pass: &no, UndoPass: undo}}, FieldsPatch{}, "stale-undo", "owner")
	if err != nil || len(stale.Skipped) != 1 || stale.Skipped[0].Reason != BulkSkipRevisionChanged {
		t.Fatalf("older Undo must not move the renewed pass: %+v %v", stale, err)
	}
	press([]BulkFieldsEntry{{EntryID: "b", Tags: &TagsPatch{ID: "tags", Add: []string{"beat"}}}}, "tag-elsewhere")
	round = check("c", 1, 1)
	press(batchSave(round, nil), "skip-last")
	check("", 0, 2)
	start = now.Add(time.Second)
	check("c,d", 2, 0) // equal pass times use the established newest-save order
	agent, err := s.Query(scope, Search{TagsField: "tags"})
	wire, _ := json.Marshal(agent)
	if err != nil || strings.Contains(string(wire), "tags_passed") || strings.Contains(string(wire), "untagged") {
		t.Fatalf("agent projection: %s %v", wire, err)
	}
}

// A song changed elsewhere before Save is skipped with its reason, the others
// are saved, and it stays to be tagged (it is not passed).
func TestTagRound_ASongChangedElsewhereIsSkippedAndStays(t *testing.T) {
	s, scope := seedRoundLibrary(t, roundSongs())
	round := roundOf(t, s, scope)
	press := batchSave(round, map[string][]string{"album 1": {"ambient"}, "album 2": {"ambient"}})
	press[2].IfFieldsRevision++ // album 3, edited in another window
	press = append(press[:5], BulkFieldsEntry{EntryID: "gone", IfFieldsRevision: 0, Pass: press[5].Pass})
	result, err := s.CommitBulkFields(scope, press, FieldsPatch{}, "stale-1", "owner")
	if err != nil || len(result.Updated) != 4 || len(result.Skipped) != 2 ||
		result.Skipped[0] != (BulkFieldsSkipped{EntryID: "album 3", Reason: BulkSkipRevisionChanged}) ||
		result.Skipped[1] != (BulkFieldsSkipped{EntryID: "gone", Reason: BulkSkipNotFound}) {
		t.Fatalf("outcome: %+v %v", result, err)
	}
	next := roundOf(t, s, scope)
	if got := batchIDs(next); got != "album 3,album 6" {
		t.Fatalf("still to tag in Album One: %s", got)
	}
	// The same key replays the first outcome.
	replay, err := s.CommitBulkFields(scope, press, FieldsPatch{}, "stale-1", "owner")
	if err != nil || !replay.Replay || len(replay.Updated) != 4 || len(replay.Skipped) != 2 {
		t.Fatalf("replay: %+v %v", replay, err)
	}
	for _, updated := range replay.Updated {
		if (updated.EntryID == "album 4" || updated.EntryID == "album 5") != updated.TagsPassed {
			t.Fatalf("replayed pass: %+v", updated)
		}
	}
}

// A pass is kept with the song and changes nothing else: neither revision,
// no field. Undo of a save sets each song's earlier tags and takes the pass
// back, so the batch shows again as it was.
func TestTagRound_PassChangesNothingElseAndUndoShowsTheBatchAgain(t *testing.T) {
	s, scope := seedRoundLibrary(t, roundSongs())
	round := roundOf(t, s, scope)
	before, _ := s.Read(scope)
	result, err := s.CommitBulkFields(scope, batchSave(round, map[string][]string{"album 1": {"Ambient"}}),
		FieldsPatch{}, "undo-1", "owner")
	if err != nil || len(result.Updated) != 6 {
		t.Fatalf("save: %+v %v", result, err)
	}
	after, _ := s.Read(scope)
	for _, id := range []string{"album 2", "album 6"} {
		was, _ := entryByID(before, id)
		now, _ := entryByID(after, id)
		if now.TagsPassedAt == nil || now.Revision != was.Revision || !reflect.DeepEqual(now.Fields, was.Fields) {
			t.Fatalf("%s: a pass changed the song: %+v -> %+v", id, was, now)
		}
	}
	if tagged, _ := entryByID(after, "album 1"); tagged.TagsPassedAt != nil || tagged.Fields.Extra["tags"][0] != "Ambient" {
		t.Fatalf("tagged song: %+v", tagged)
	}
	undo := []BulkFieldsEntry{}
	no := false
	for _, updated := range result.Updated {
		entry := BulkFieldsEntry{EntryID: updated.EntryID, IfFieldsRevision: updated.Fields.Revision}
		if updated.TagsPassed {
			entry.Pass = &no
		} else {
			entry.Tags = &TagsPatch{ID: "tags", Set: &[]string{}}
		}
		undo = append(undo, entry)
	}
	if _, err := s.CommitBulkFields(scope, undo, FieldsPatch{}, "undo-2", "owner"); err != nil {
		t.Fatal(err)
	}
	if again := roundOf(t, s, scope); again.Left != 20 || batchIDs(again) != batchIDs(round) {
		t.Fatalf("Undo shows the batch again: %+v", again)
	}
	// A library with no pass stores no pass field: older documents read on.
	doc, _ := s.Read(scope)
	encoded, _ := json.Marshal(doc)
	if strings.Contains(string(encoded), "tags_passed_at") {
		t.Fatal("a library with no pass names the field")
	}
}

// A tag new to the Home is kept in the first spelling the press gives it, so
// one save never stores two; a tag the Home has keeps the Home's spelling.
func TestTagRound_OneSpellingPerTagInOnePress(t *testing.T) {
	s, scope := seedRoundLibrary(t, roundSongs())
	round := roundOf(t, s, scope)
	if _, err := s.CommitBulkFields(scope, batchSave(round, map[string][]string{
		"album 1": {"Lo Fi"}, "album 2": {"lo  fi"}, "album 3": {"LO FI", "beat"}}), FieldsPatch{}, "spell-1", "owner"); err != nil {
		t.Fatal(err)
	}
	doc, _ := s.Read(scope)
	for _, id := range []string{"album 1", "album 2", "album 3"} {
		entry, _ := entryByID(doc, id)
		if entry.Fields.Extra["tags"][0] != "Lo Fi" {
			t.Fatalf("%s = %v", id, entry.Fields.Extra["tags"])
		}
	}
	next := roundOf(t, s, scope)
	if _, err := s.CommitBulkFields(scope, batchSave(next, map[string][]string{"sketch 1": {"lo fi"}}), FieldsPatch{}, "spell-2", "owner"); err != nil {
		t.Fatal(err)
	}
	doc, _ = s.Read(scope)
	if entry, _ := entryByID(doc, "sketch 1"); entry.Fields.Extra["tags"][0] != "Lo Fi" {
		t.Fatalf("the Home's spelling: %v", entry.Fields.Extra["tags"])
	}
}

// A per-song request is either every song its own or the old shared patch,
// one tags field, and the tag rules hold.
func TestTagRound_PerSongRequestShape(t *testing.T) {
	s, scope := seedRoundLibrary(t, roundSongs())
	round := roundOf(t, s, scope)
	yes := true
	cases := map[string]struct {
		entries []BulkFieldsEntry
		patch   FieldsPatch
	}{
		"mixed with a shared patch": {batchSave(round, nil), addTags("beat")},
		"a song with neither":       {[]BulkFieldsEntry{{EntryID: "album 1", Pass: &yes}, {EntryID: "album 2"}}, FieldsPatch{}},
		"two fields": {[]BulkFieldsEntry{{EntryID: "album 1", Tags: &TagsPatch{ID: "tags", Add: []string{"a"}}},
			{EntryID: "album 2", Tags: &TagsPatch{ID: "style", Add: []string{"b"}}}}, FieldsPatch{}},
		"a tag too long": {[]BulkFieldsEntry{{EntryID: "album 1", Tags: &TagsPatch{ID: "tags",
			Add: []string{strings.Repeat("x", MaxTagRunes+1)}}}}, FieldsPatch{}},
		"nine tags": {[]BulkFieldsEntry{{EntryID: "album 1", Tags: &TagsPatch{ID: "tags",
			Add: []string{"a", "b", "c", "d", "e", "f", "g", "h", "i"}}}}, FieldsPatch{}},
	}
	for name, c := range cases {
		if _, err := s.CommitBulkFields(scope, c.entries, c.patch, "shape-"+strings.ReplaceAll(name, " ", "-"), "owner"); !errors.Is(err, ErrConflict) {
			t.Errorf("%s: err = %v, want a refusal", name, err)
		}
	}
	if again := roundOf(t, s, scope); again.Left != 20 {
		t.Fatalf("a refused press wrote: %+v", again)
	}
}

// Go through them again takes back the passes of the songs still without
// tags; tagged songs keep theirs and a retry changes nothing more.
func TestTagRound_AgainTakesBackThePassesOfSongsWithoutTags(t *testing.T) {
	s, scope := seedRoundLibrary(t, roundSongs())
	for i := 0; i < 4; i++ {
		round := roundOf(t, s, scope)
		tags := map[string][]string{}
		if i == 0 {
			tags["album 1"] = []string{"ambient"}
		}
		if _, err := s.CommitBulkFields(scope, batchSave(round, tags), FieldsPatch{}, fmt.Sprintf("skip-%d", i), "owner"); err != nil {
			t.Fatal(err)
		}
	}
	done := roundOf(t, s, scope)
	if done.Left != 0 || done.Passed != 19 || done.Batch != nil {
		t.Fatalf("all passed: %+v", done)
	}
	cleared, replay, err := s.AgainTagRound(scope, "tags", "again-1", "owner")
	if err != nil || replay || cleared != 19 {
		t.Fatalf("again: %d %v %v", cleared, replay, err)
	}
	if _, replay, err := s.AgainTagRound(scope, "tags", "again-1", "owner"); err != nil || !replay {
		t.Fatalf("again replay: %v %v", replay, err)
	}
	again := roundOf(t, s, scope)
	if again.Left != 19 || again.Passed != 0 || batchIDs(again) != "album 2,album 3,album 4,album 5,album 6" {
		t.Fatalf("again: %+v", again)
	}
}

// Songs a reading leaves out are never in a round nor counted; a read-only
// Home's press is refused.
func TestTagRound_LeftOutSongsAndARefusedHome(t *testing.T) {
	s, scope := seedRoundLibrary(t, roundSongs())
	doc, _ := s.Read(scope)
	if _, _, err := s.mutate(scope, doc.Revision, operation{key: "leave-out", action: "seed", digest: "leave"},
		func(current *Document) (string, error) {
			current.Readings = []FolderReading{{SchemaVersion: readingSchemaVersion, RootID: "music", Revision: 1,
				Rulings: []Ruling{{Branch: "Sketches", Verdict: VerdictLeftOut, Reason: ReasonOther, ConfirmedAt: roundNow}}}}
			return "leave-out", nil
		}); err != nil {
		t.Fatal(err)
	}
	round := roundOf(t, s, scope)
	if round.Left != 9 || strings.Contains(batchIDs(round), "sketch") {
		t.Fatalf("left out: %+v", round)
	}
	for i := 0; i < 2; i++ {
		round = roundOf(t, s, scope)
		if strings.Contains(batchIDs(round), "sketch") {
			t.Fatalf("a left-out song in a batch: %s", batchIDs(round))
		}
		if _, err := s.CommitBulkFields(scope, batchSave(round, nil), FieldsPatch{}, fmt.Sprintf("lo-%d", i), "owner"); err != nil {
			t.Fatal(err)
		}
	}
	yes := true
	if result, err := s.CommitBulkFields(scope, []BulkFieldsEntry{{EntryID: "old sketch", Pass: &yes}}, FieldsPatch{}, "lo-pass", "owner"); err != nil ||
		len(result.Skipped) != 1 || result.Skipped[0].Reason != BulkSkipNotFound {
		t.Fatalf("passing a left-out song: %+v %v", result, err)
	}
	if _, err := s.TagRound(scope, "", "UTC", time.Time{}); !errors.Is(err, ErrConflict) {
		t.Fatalf("no tags field: %v", err)
	}
	if _, err := s.TagRound(scope, "tags", "not a zone", time.Time{}); !errors.Is(err, ErrConflict) {
		t.Fatalf("bad zone: %v", err)
	}
}

// A tag in use that the song's own name or its folder's name holds as whole
// words is suggested, capitals and punctuation aside, never inside a longer
// word; only tags already in use, and none in a Home with no tags.
func TestTagsFromName_WholeWordsOfTagsInUse(t *testing.T) {
	uses := []TagUse{{Value: "Ambient", Count: 5}, {Value: "lo fi", Count: 2}, {Value: "beat", Count: 2},
		{Value: "sketch", Count: 1}, {Value: "idea", Count: 1}}
	cases := map[string]struct {
		name, folder string
		want         []string
	}{
		"two words":                {"lo-fi idea 3", "", []string{"lo fi", "idea"}},
		"capitals":                 {"AMBIENT sketch 4", "", []string{"Ambient", "sketch"}},
		"inside a longer word":     {"heartbeat", "", nil},
		"a word inside the tag":    {"lo", "", nil},
		"the folder's name":        {"take 2", "Beat Tapes", []string{"beat"}},
		"punctuation in a name":    {"beat_(final)", "", []string{"beat"}},
		"the words apart":          {"lo and fi", "", nil},
		"several, most used first": {"beat sketch ambient", "", []string{"Ambient", "beat", "sketch"}},
	}
	for name, c := range cases {
		if got := tagsFromName(c.name, c.folder, uses); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: %q in %q = %v, want %v", name, c.name, c.folder, got, c.want)
		}
	}
	if got := tagsFromName("ambient sketch", "", nil); got != nil {
		t.Fatalf("no tags in use: %v", got)
	}
}

// A tag first used earlier in the round is suggested from the next batch on.
func TestTagRound_ATagFirstUsedInTheRoundIsSuggestedNext(t *testing.T) {
	s, scope := seedRoundLibrary(t, roundSongs())
	round := roundOf(t, s, scope)
	for _, row := range round.Batch.Rows {
		if len(row.FromName) > 0 {
			t.Fatalf("suggested before any tag is in use: %+v", row)
		}
	}
	tags := map[string][]string{}
	for _, row := range round.Batch.Rows {
		tags[row.ID] = []string{"ambient"}
	}
	if _, err := s.CommitBulkFields(scope, batchSave(round, tags), FieldsPatch{}, "name-1", "owner"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CommitBulkFields(scope, batchSave(roundOf(t, s, scope), nil), FieldsPatch{}, "name-2", "owner"); err != nil {
		t.Fatal(err)
	}
	last := roundOf(t, s, scope)
	for _, row := range last.Batch.Rows {
		want := []string(nil)
		if strings.HasPrefix(row.Name, "ambient") {
			want = []string{"ambient"}
		}
		if !reflect.DeepEqual(row.FromName, want) {
			t.Fatalf("%s from the name = %v, want %v", row.Name, row.FromName, want)
		}
	}
}

// A Home of a thousand songs draws its round in one read of the whole Home.
func TestTagRound_AThousandSongs(t *testing.T) {
	songs := []roundSong{}
	for i := 0; i < 1000; i++ {
		songs = append(songs, roundSong{fmt.Sprintf("song %04d", i), fmt.Sprintf("Folder %02d/song %04d", i%40, i), i})
	}
	s, scope := seedRoundLibrary(t, songs)
	start := time.Now()
	round := roundOf(t, s, scope)
	if round.Left != 1000 || round.Batch.Label != "Folder 00" || len(round.Batch.Rows) != 8 || round.Batch.Left != 25 {
		t.Fatalf("thousand: left %d batch %+v", round.Left, round.Batch)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("round read took %s", elapsed)
	}
}
