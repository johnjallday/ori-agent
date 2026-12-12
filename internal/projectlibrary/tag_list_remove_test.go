package projectlibrary

import (
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"
)

// Removing a word songs hold (remove-used-tag): Edit list asks first, the
// owner's yes takes the word off every song and off the list in one write, and
// its Undo puts it back on the songs that did not change since.

// tagSongs gives each song its own tags, in order, in one press.
func tagSongs(t *testing.T, s *Store, scope Scope, key string, tags map[string][]string) {
	t.Helper()
	ids := make([]string, 0, len(tags))
	for id := range tags {
		ids = append(ids, id)
	}
	entries := storeEntries(t, s, scope, ids...)
	for i := range entries {
		entries[i].Tags = &TagsPatch{ID: "tags", Add: tags[entries[i].EntryID]}
	}
	result, err := s.CommitBulkFields(scope, entries, FieldsPatch{}, key, "owner")
	if err != nil || len(result.Skipped) != 0 {
		t.Fatalf("tag songs: %+v %v", result, err)
	}
}

func ifCount(n int) *int { return &n }

func docRevision(t *testing.T, s *Store, scope Scope) int64 {
	t.Helper()
	doc, err := s.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	return doc.Revision
}

// The acceptance demo's Base: three songs hold #house, one of them no other
// tag, and a fourth holds only other tags.
func houseLibrary(t *testing.T) (*Store, Scope) {
	t.Helper()
	s, scope := seedRoundLibrary(t, []roundSong{{"a", "A/a", 1}, {"b", "A/b", 2}, {"c", "A/c", 3}, {"d", "A/d", 4}})
	tagSongs(t, s, scope, "seed", map[string][]string{
		"a": {"house"}, "b": {"dark", "house", "chill"}, "c": {"house", "beat"}, "d": {"dark"},
	})
	return s, scope
}

func TestEditTagList_RemovingAWordSongsHoldAsksThenTakesItOffAndUndoPutsItBack(t *testing.T) {
	s, scope := houseLibrary(t)
	before := fieldsRevisions(t, s, scope)
	revision := docRevision(t, s, scope)

	// × asks: how many songs hold it, and how many would have no tags left.
	asked := editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "House"}, "ask")
	if asked.Refused != TagListRefusedInUse || asked.Count != 3 || asked.Untagged != 1 || asked.Value != "house" ||
		asked.Kind != "genre" || len(asked.TakenFrom) != 0 || asked.List.Revision != 0 {
		t.Fatalf("question = %+v", asked)
	}
	if docRevision(t, s, scope) != revision {
		t.Fatal("the question wrote the document")
	}

	// Take it off 3 songs: off the songs and off the list, in one write.
	took := editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "house", IfCount: ifCount(3)}, "take")
	if took.Refused != "" || took.Count != 3 || took.Value != "house" || took.Kind != "genre" || took.List.Revision != 1 ||
		listRows(took.List)[0] != "genre: hiphop r&b pop rock electronic ambient jazz" {
		t.Fatalf("take off = %+v rows %q", took, listRows(took.List))
	}
	if got := docRevision(t, s, scope); got != revision+1 {
		t.Fatalf("one write: document %d→%d", revision, got)
	}
	after := fieldsRevisions(t, s, scope)
	places := map[string]int{}
	for _, song := range took.TakenFrom {
		places[song.EntryID] = song.At
		if song.IfFieldsRevision != after[song.EntryID] || after[song.EntryID] != before[song.EntryID]+1 || song.Value != "" {
			t.Fatalf("taken from %+v: revision %d (was %d)", song, after[song.EntryID], before[song.EntryID])
		}
	}
	if !reflect.DeepEqual(places, map[string]int{"a": 0, "b": 1, "c": 0}) || after["d"] != before["d"] {
		t.Fatalf("taken from %+v; d's revision %d→%d", took.TakenFrom, before["d"], after["d"])
	}
	for id, want := range map[string][]string{"a": nil, "b": {"dark", "chill"}, "c": {"beat"}, "d": {"dark"}} {
		if got := storeTags(t, s, scope, id); !reflect.DeepEqual(got, want) {
			t.Fatalf("%s's tags = %v, want %v", id, got, want)
		}
	}
	doc, _ := s.Read(scope)
	if !reflect.DeepEqual(doc.TagList.Removed, []string{"house"}) || doc.songsToTag("tags") != 1 {
		t.Fatalf("list %+v; untagged %d", doc.TagList, doc.songsToTag("tags"))
	}
	// A page that read a song before is refused for it, not merged.
	stale := []BulkFieldsEntry{{EntryID: "b", IfFieldsRevision: before["b"]}}
	if result, err := s.CommitBulkFields(scope, stale, addTags("melodic"), "stale-panel", "owner"); err != nil ||
		len(result.Skipped) != 1 || result.Skipped[0].Reason != BulkSkipRevisionChanged {
		t.Fatalf("a Tags panel read before: %+v %v", result, err)
	}

	// Undo: back on each song where it stood, and back under Genre.
	back := editList(t, s, scope, TagListEdit{Action: TagListActionPutBack, Value: "house", Kind: "genre", IfRevision: 1,
		TakenFrom: took.TakenFrom}, "undo")
	if back.Refused != "" || back.Count != 3 || back.Kind != "genre" || back.List.Revision != 2 ||
		listRows(back.List)[0] != "genre: hiphop r&b pop rock electronic house ambient jazz" {
		t.Fatalf("put back = %+v rows %q", back, listRows(back.List))
	}
	for id, want := range map[string][]string{"a": {"house"}, "b": {"dark", "house", "chill"}, "c": {"house", "beat"}, "d": {"dark"}} {
		if got := storeTags(t, s, scope, id); !reflect.DeepEqual(got, want) {
			t.Fatalf("%s's tags after Undo = %v, want %v", id, got, want)
		}
	}
	doc, _ = s.Read(scope)
	if len(doc.TagList.Removed) != 0 || len(doc.TagList.Words) != 0 || doc.songsToTag("tags") != 0 {
		t.Fatalf("list after Undo %+v; untagged %d", doc.TagList, doc.songsToTag("tags"))
	}
}

func TestEditTagList_TheNumberBetweenTheQuestionAndThePress(t *testing.T) {
	s, scope := houseLibrary(t)
	// Another computer gives #house to a fourth song: nothing is written and
	// the question comes back with 4.
	tagSongs(t, s, scope, "fourth", map[string][]string{"d": {"house"}})
	revision := docRevision(t, s, scope)
	again := editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "house", IfCount: ifCount(3)}, "press-3")
	if again.Refused != TagListRefusedInUse || again.Count != 4 || again.Untagged != 1 || docRevision(t, s, scope) != revision {
		t.Fatalf("more songs by the press = %+v", again)
	}
	if got := storeTags(t, s, scope, "d"); !reflect.DeepEqual(got, []string{"dark", "house"}) {
		t.Fatalf("d's tags = %v", got)
	}
	// Fewer by the press: it goes ahead and reports the real number.
	doc, _ := s.Read(scope)
	a, _ := entryByID(doc, "a")
	if _, err := s.CommitBulkFields(scope, []BulkFieldsEntry{{EntryID: "a", IfFieldsRevision: a.Fields.Revision}},
		removeTags("house"), "fewer", "owner"); err != nil {
		t.Fatal(err)
	}
	took := editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "house", IfCount: ifCount(4)}, "press-4")
	if took.Refused != "" || took.Count != 3 || len(took.TakenFrom) != 3 {
		t.Fatalf("fewer songs by the press = %+v", took)
	}
	// A yes for a word no song holds any more is a plain removal.
	if gone := editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "chill", IfCount: ifCount(0), IfRevision: 1}, "none"); gone.Refused != TagListRefusedInUse || gone.Count != 1 {
		t.Fatalf("chill on b = %+v", gone)
	}
}

func TestEditTagList_AWordNoSongHoldsIsRemovedWithoutAQuestion(t *testing.T) {
	s, scope := houseLibrary(t)
	songs := fieldsRevisions(t, s, scope)
	removed := editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "jazz"}, "jazz")
	if removed.Refused != "" || removed.Count != 0 || len(removed.TakenFrom) != 0 || removed.List.Revision != 1 {
		t.Fatalf("remove jazz = %+v", removed)
	}
	if after := fieldsRevisions(t, s, scope); !reflect.DeepEqual(after, songs) {
		t.Fatalf("a removal no song holds touched songs: %v → %v", songs, after)
	}
}

func TestEditTagList_UndoKeepsWhatChangedSince(t *testing.T) {
	s, scope := houseLibrary(t)
	took := editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "house", IfCount: ifCount(3)}, "take")

	// A retried press: nothing more, and no Undo handed back.
	revision := docRevision(t, s, scope)
	replay := editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "house", IfCount: ifCount(3)}, "take")
	if !replay.Replay || replay.Count != 0 || len(replay.TakenFrom) != 0 || docRevision(t, s, scope) != revision {
		t.Fatalf("retried press = %+v", replay)
	}

	// Meanwhile: #house typed back on a (plain field, the list untouched), and
	// c given a sixth, seventh and eighth tag.
	tagSongs(t, s, scope, "typed", map[string][]string{"a": {"house"}})
	tagSongs(t, s, scope, "full", map[string][]string{"c": {"t1", "t2", "t3", "t4", "t5", "t6", "t7"}})
	back := editList(t, s, scope, TagListEdit{Action: TagListActionPutBack, Value: "house", Kind: "genre", IfRevision: 1,
		TakenFrom: took.TakenFrom}, "undo")
	if back.Count != 1 || listRows(back.List)[0] != "genre: hiphop r&b pop rock electronic house ambient jazz" {
		t.Fatalf("put back = %+v rows %q", back, listRows(back.List))
	}
	for id, want := range map[string][]string{
		"a": {"house"}, "b": {"dark", "house", "chill"}, "c": {"beat", "t1", "t2", "t3", "t4", "t5", "t6", "t7"},
	} {
		if got := storeTags(t, s, scope, id); !reflect.DeepEqual(got, want) {
			t.Fatalf("%s's tags = %v, want %v", id, got, want)
		}
	}
	// A retried Undo: nothing more.
	revision = docRevision(t, s, scope)
	if again := editList(t, s, scope, TagListEdit{Action: TagListActionPutBack, Value: "house", Kind: "genre", IfRevision: 1,
		TakenFrom: took.TakenFrom}, "undo"); !again.Replay || docRevision(t, s, scope) != revision {
		t.Fatalf("retried Undo = %+v", again)
	}
	if _, err := s.EditTagList(scope, "tags", musicKinds(), TagListEdit{Action: TagListActionPutBack, Value: "house", Kind: "genre",
		IfRevision: 1, TakenFrom: took.TakenFrom}, "undo-new-key", "owner"); !errors.Is(err, ErrTagListChanged) {
		t.Fatalf("an Undo pressed again from the same page: %v", err)
	}
}

func TestEditTagList_AStaleListRefusesTheUndoAndWritesNothing(t *testing.T) {
	s, scope := houseLibrary(t)
	took := editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "house", IfCount: ifCount(3)}, "take")
	editList(t, s, scope, TagListEdit{Action: TagListActionAdd, Value: "drill", Kind: "genre", IfRevision: 1}, "add")
	revision := docRevision(t, s, scope)
	_, err := s.EditTagList(scope, "tags", musicKinds(), TagListEdit{Action: TagListActionPutBack, Value: "house", Kind: "genre",
		IfRevision: 1, TakenFrom: took.TakenFrom}, "undo", "owner")
	if !errors.Is(err, ErrTagListChanged) || docRevision(t, s, scope) != revision || storeTags(t, s, scope, "a") != nil {
		t.Fatalf("stale Undo: %v", err)
	}
	// And a stale press of the question writes nothing either.
	if _, err := s.EditTagList(scope, "tags", musicKinds(), TagListEdit{Action: TagListActionRemove, Value: "dark", IfCount: ifCount(2)},
		"stale-press", "owner"); !errors.Is(err, ErrTagListChanged) || !reflect.DeepEqual(storeTags(t, s, scope, "d"), []string{"dark"}) {
		t.Fatalf("stale press: %v", err)
	}
}

func TestEditTagList_TheWordLeavesSongsAReadingLeavesOut(t *testing.T) {
	s, scope := seedRoundLibrary(t, []roundSong{{"kept", "Album/kept", 1}, {"out", "Sketches/out", 2}, {"also out", "Sketches/also", 3}})
	tagSongs(t, s, scope, "seed", map[string][]string{"kept": {"house"}, "out": {"dark", "house"}, "also out": {"drone"}})
	doc, _ := s.Read(scope)
	if _, _, err := s.mutate(scope, doc.Revision, operation{key: "leave-out", action: "seed", digest: "leave"},
		func(current *Document) (string, error) {
			current.Readings = []FolderReading{{SchemaVersion: readingSchemaVersion, RootID: "music", Revision: 1,
				Rulings: []Ruling{{Branch: "Sketches", Verdict: VerdictLeftOut, Reason: ReasonOther, ConfirmedAt: roundNow}}}}
			return "leave-out", nil
		}); err != nil {
		t.Fatal(err)
	}
	// The numbers a person reads count the kept songs only.
	asked := editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "house"}, "ask")
	if asked.Refused != TagListRefusedInUse || asked.Count != 1 || asked.Untagged != 1 {
		t.Fatalf("question = %+v", asked)
	}
	took := editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "house", IfCount: ifCount(1)}, "take")
	if took.Count != 1 || len(took.TakenFrom) != 2 || storeTags(t, s, scope, "out")[0] != "dark" || len(storeTags(t, s, scope, "out")) != 1 {
		t.Fatalf("take off = %+v; out holds %v", took, storeTags(t, s, scope, "out"))
	}
	back := editList(t, s, scope, TagListEdit{Action: TagListActionPutBack, Value: "house", Kind: "genre", IfRevision: 1,
		TakenFrom: took.TakenFrom}, "undo")
	if back.Count != 1 || !reflect.DeepEqual(storeTags(t, s, scope, "out"), []string{"dark", "house"}) {
		t.Fatalf("put back = %+v; out holds %v", back, storeTags(t, s, scope, "out"))
	}
	// A word only left-out songs hold is not on the list to remove.
	if missing := editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "drone", IfRevision: 2}, "drone"); missing.Refused != TagListRefusedMissing {
		t.Fatalf("drone = %+v", missing)
	}
}

func TestEditTagList_PastTheBulkCapInOneWrite(t *testing.T) {
	songs := []roundSong{}
	for i := 0; i < MaxBulkEntries+50; i++ {
		songs = append(songs, roundSong{fmt.Sprintf("s%03d", i), fmt.Sprintf("A/s%03d", i), i})
	}
	s, scope := seedRoundLibrary(t, songs)
	for start := 0; start < len(songs); start += MaxBulkEntries {
		ids := []string{}
		for _, song := range songs[start:min(start+MaxBulkEntries, len(songs))] {
			ids = append(ids, song.id)
		}
		if _, err := s.CommitBulkFields(scope, storeEntries(t, s, scope, ids...), addTags("house"), fmt.Sprintf("seed-%d", start), "owner"); err != nil {
			t.Fatal(err)
		}
	}
	revision := docRevision(t, s, scope)
	took := editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "house", IfCount: ifCount(150)}, "take")
	doc, _ := s.Read(scope)
	if took.Count != 150 || len(took.TakenFrom) != 150 || doc.Revision != revision+1 || doc.songsToTag("tags") != 150 {
		t.Fatalf("take off 150: count %d, %d songs, document %d→%d, untagged %d", took.Count, len(took.TakenFrom), revision, doc.Revision,
			doc.songsToTag("tags"))
	}
	back := editList(t, s, scope, TagListEdit{Action: TagListActionPutBack, Value: "house", Kind: "genre", IfRevision: 1,
		TakenFrom: took.TakenFrom}, "undo")
	doc, _ = s.Read(scope)
	if back.Count != 150 || doc.Revision != revision+2 || doc.songsToTag("tags") != 0 {
		t.Fatalf("put back 150: %d, document %d, untagged %d", back.Count, doc.Revision, doc.songsToTag("tags"))
	}
}

// A song passed in a round and tagged since keeps its pass: left with no tags,
// it joins the round where that pass puts it.
func TestEditTagList_ASongLeftWithNoTagsKeepsItsPass(t *testing.T) {
	s, scope := seedRoundLibrary(t, []roundSong{{"a", "A/a", 1}, {"b", "A/b", 2}})
	yes := true
	if _, err := s.CommitBulkFields(scope, []BulkFieldsEntry{{EntryID: "a", Pass: &yes}}, FieldsPatch{}, "pass", "owner"); err != nil {
		t.Fatal(err)
	}
	tagSongs(t, s, scope, "seed", map[string][]string{"a": {"house"}, "b": {"house"}})
	doc, _ := s.Read(scope)
	passed, _ := entryByID(doc, "a")
	editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "house", IfCount: ifCount(2)}, "take")
	doc, _ = s.Read(scope)
	after, _ := entryByID(doc, "a")
	if passed.TagsPassedAt == nil || after.TagsPassedAt == nil || !after.TagsPassedAt.Equal(*passed.TagsPassedAt) {
		t.Fatalf("a's pass %v → %v", passed.TagsPassedAt, after.TagsPassedAt)
	}
	// Counted as passed in the sitting it was passed in; in a later sitting,
	// after the fresh song.
	if round := roundOf(t, s, scope); round.Left != 1 || round.Passed != 1 || batchIDs(round) != "b" {
		t.Fatalf("round = left %d passed %d batch %q", round.Left, round.Passed, batchIDs(round))
	}
	later, err := s.TagRound(scope, "tags", "UTC", after.TagsPassedAt.Add(time.Second))
	if err != nil || later.Left != 2 || batchIDs(later) != "b" {
		t.Fatalf("a later sitting = left %d batch %q (%v)", later.Left, batchIDs(later), err)
	}
}

func TestEditTagList_RemoveAndPutBackRefusals(t *testing.T) {
	s, scope := houseLibrary(t)
	took := editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "house", IfCount: ifCount(3)}, "take")
	song := took.TakenFrom[0]
	twice := []TagTakenFrom{song, song}
	for name, edit := range map[string]TagListEdit{
		"a number on an add":         {Action: TagListActionAdd, Value: "drill", Kind: "genre", IfRevision: 1, IfCount: ifCount(1)},
		"a negative number":          {Action: TagListActionRemove, Value: "dark", IfRevision: 1, IfCount: ifCount(-1)},
		"songs on a remove":          {Action: TagListActionRemove, Value: "dark", IfRevision: 1, TakenFrom: took.TakenFrom},
		"songs on a restore":         {Action: TagListActionRestore, Value: "house", Kind: "genre", IfRevision: 1, TakenFrom: took.TakenFrom},
		"a put back with no songs":   {Action: TagListActionPutBack, Value: "house", Kind: "genre", IfRevision: 1},
		"a put back to no kind":      {Action: TagListActionPutBack, Value: "house", Kind: "era", IfRevision: 1, TakenFrom: took.TakenFrom},
		"a song twice":               {Action: TagListActionPutBack, Value: "house", Kind: "genre", IfRevision: 1, TakenFrom: twice},
		"a place past eight":         {Action: TagListActionPutBack, Value: "house", Kind: "genre", IfRevision: 1, TakenFrom: []TagTakenFrom{{EntryID: "a", IfFieldsRevision: 2, At: MaxTags}}},
		"another word as a spelling": {Action: TagListActionPutBack, Value: "house", Kind: "genre", IfRevision: 1, TakenFrom: []TagTakenFrom{{EntryID: "a", IfFieldsRevision: 2, Value: "dark"}}},
		"no revision":                {Action: TagListActionPutBack, Value: "house", Kind: "genre", IfRevision: 1, TakenFrom: []TagTakenFrom{{EntryID: "a"}}},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := s.EditTagList(scope, "tags", musicKinds(), edit, "k-"+strings.ReplaceAll(name, " ", "-"), "owner"); !errors.Is(err, ErrConflict) {
				t.Fatalf("err = %v, want a conflict", err)
			}
		})
	}
	if got := storeTags(t, s, scope, "a"); got != nil {
		t.Fatalf("a refused request wrote a song: %v", got)
	}
}
