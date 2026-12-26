package projectlibrary

import (
	"errors"
	"slices"
	"testing"
	"time"
)

func relatedSong(t *testing.T, s *Store, scope Scope, note string) RelatedSong {
	t.Helper()
	related, err := s.RelatedSongs(scope, []string{note})
	if err != nil {
		t.Fatal(err)
	}
	return related[note]
}

func TestNoteSong_FollowsTheSongsIDAndStarsNothing(t *testing.T) {
	s, scope := starLibrary(t, 3)
	before, _ := s.Read(scope)
	for range 2 {
		if err := s.SetNoteSong(scope, "n1", "song 01", nil); err != nil {
			t.Fatal(err)
		}
	}
	doc, _ := s.Read(scope)
	if len(doc.NoteSongs) != 1 || doc.Revision != before.Revision || catalogEntry(doc, "song 01").StarredAt != nil {
		t.Fatalf("relation: %+v", doc.NoteSongs)
	}
	if got := relatedSong(t, s, scope, "n1"); got.EntryID != "song 01" || got.Name == "" {
		t.Fatalf("read back: %+v", got)
	}
	if err := s.SetNoteSong(scope, "n1", "missing", nil); !errors.Is(err, ErrNotCurrent) {
		t.Fatalf("an unknown song was related: %v", err)
	}
	if got := relatedSong(t, s, scope, "n1"); got.EntryID != "song 01" {
		t.Fatalf("a refused change moved the relation: %+v", got)
	}
	if err := s.SetNoteSong(scope, "n1", "", nil); err != nil || relatedSong(t, s, scope, "n1") != (RelatedSong{}) {
		t.Fatalf("relation not removed: %v", err)
	}
}

func TestNoteSong_KeepsTheNameOfASongThatIsGone(t *testing.T) {
	s, scope := starLibrary(t, 3)
	if err := s.SetNoteSong(scope, "n1", "song 01", nil); err != nil {
		t.Fatal(err)
	}
	name := relatedSong(t, s, scope, "n1").Name
	doc, _ := s.Read(scope)
	if dropped := droppedOnSplit(doc, *catalogEntry(doc, "song 01"), ""); !slices.ContainsFunc(dropped, func(d SplitDrop) bool { return d.Field == "note_songs" }) {
		t.Fatalf("a split hid the relation: %+v", dropped)
	}
	// Forgetting the song takes its record; another song now has its name.
	if _, _, err := s.mutate(scope, doc.Revision, operation{key: newID(), action: "test", digest: "test", unrecorded: true}, func(now *Document) (string, error) {
		removeEntryRecords(now, "song 01", s.now().UTC())
		catalogEntry(*now, "song 02").Fields.DisplayName = name
		return "song 02", nil
	}); err != nil {
		t.Fatal(err)
	}
	if got := relatedSong(t, s, scope, "n1"); got != (RelatedSong{Name: name}) {
		t.Fatalf("the relation moved or was lost: %+v", got)
	}
}

func TestNoteSong_ForgetsDeletedNotesButNotOneBeingSaved(t *testing.T) {
	s, scope := starLibrary(t, 2)
	now := time.Now().UTC()
	s.now = func() time.Time { return now }
	related := func() []string {
		doc, err := s.Read(scope)
		if err != nil {
			t.Fatal(err)
		}
		ids := []string{}
		for _, r := range doc.NoteSongs {
			ids = append(ids, r.NoteID)
		}
		return ids
	}
	for _, id := range []string{"kept", "deleted"} {
		if err := s.SetNoteSong(scope, id, "song 00", nil); err != nil {
			t.Fatal(err)
		}
	}
	if got := related(); !slices.Equal(got, []string{"kept", "deleted"}) {
		t.Fatalf("a relation whose note is being saved was dropped: %v", got)
	}
	now = now.Add(2 * noteSongGrace)
	if err := s.SetNoteSong(scope, "new", "song 01", []string{"kept"}); err != nil {
		t.Fatal(err)
	}
	if got := related(); !slices.Equal(got, []string{"kept", "new"}) {
		t.Fatalf("relations: %v", got)
	}
}

func TestNoteSongs_RefusesRecordsThatSayNothing(t *testing.T) {
	good := NoteSong{NoteID: "n", EntryID: "e", SongName: "Night", RelatedAt: time.Now()}
	bad := []NoteSong{{}, {NoteID: "n", EntryID: "e"}, {NoteID: "n", RelatedAt: time.Now()}, {NoteID: "n", EntryID: "e", SongName: "a\nb", RelatedAt: time.Now()}}
	if !noteSongsValid([]NoteSong{good}) || noteSongsValid([]NoteSong{good, good}) {
		t.Fatal("one note has one song")
	}
	for _, record := range bad {
		if noteSongsValid([]NoteSong{record}) {
			t.Errorf("accepted %+v", record)
		}
	}
}
