package projectlibrary

import (
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

// A Base's list of tag words by kind (tags-by-kind): drawn on every owner read
// from the declared kinds, the owner's record and the tags in use.

func musicKinds() *projecttemplates.ProjectCardTagKinds {
	return &projecttemplates.ProjectCardTagKinds{
		{ID: "genre", Label: "Genre", Words: []string{"hiphop", "r&b", "pop", "rock", "electronic", "house", "ambient", "jazz"}},
		{ID: "type", Label: "Type", Words: []string{"beat", "song", "instrumental", "remix", "cover", "sketch"}},
		{ID: "mood", Label: "Mood", Words: []string{"dark", "melodic", "upbeat", "chill", "heavy"}},
	}
}

// listRows is the drawn list as "kind: word word" lines, for comparing.
func listRows(view *TagListView) []string {
	rows := []string{}
	for _, kind := range view.Kinds {
		line := kind.ID + ":"
		for _, word := range kind.Words {
			line += " " + word.Value
		}
		rows = append(rows, line)
	}
	return rows
}

func roundByKind(t *testing.T, s *Store, scope Scope) TagRound {
	t.Helper()
	round, err := s.TagRoundByKind(scope, "tags", musicKinds(), "UTC", time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	return round
}

// storeEntries are the songs at the fields revision they have now.
func storeEntries(t *testing.T, s *Store, scope Scope, ids ...string) []BulkFieldsEntry {
	t.Helper()
	doc, err := s.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	requested := []BulkFieldsEntry{}
	for _, id := range ids {
		entry, ok := entryByID(doc, id)
		if !ok {
			t.Fatalf("no entry %s", id)
		}
		requested = append(requested, BulkFieldsEntry{EntryID: id, IfFieldsRevision: entry.Fields.Revision})
	}
	return requested
}

func storeTags(t *testing.T, s *Store, scope Scope, id string) []string {
	t.Helper()
	doc, err := s.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	entry, _ := entryByID(doc, id)
	return entry.Fields.Extra["tags"]
}

func setTagList(t *testing.T, s *Store, scope Scope, list *TagList) {
	t.Helper()
	doc, err := s.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.mutate(scope, doc.Revision, operation{key: "list-fixture-" + time.Now().Format(time.RFC3339Nano), action: "seed", digest: "fixture"},
		func(doc *Document) (string, error) {
			doc.TagList = list
			return "list-fixture", nil
		}); err != nil {
		t.Fatal(err)
	}
}

func TestTagList_ANewBaseOffersTheStarterWordsByKind(t *testing.T) {
	s, scope := seedRoundLibrary(t, []roundSong{{"Trap Beat", "Beats/Trap Beat", 1}, {"Heartbeat", "Beats/Heartbeat", 2}})
	round := roundByKind(t, s, scope)
	if round.TagList == nil || round.TagList.Revision != 0 {
		t.Fatalf("list = %+v, want one at revision 0", round.TagList)
	}
	want := []string{
		"genre: hiphop r&b pop rock electronic house ambient jazz",
		"type: beat song instrumental remix cover sketch",
		"mood: dark melodic upbeat chill heavy",
	}
	if got := listRows(round.TagList); !reflect.DeepEqual(got, want) {
		t.Fatalf("rows = %q, want %q (no Other while no word is in no kind)", got, want)
	}
	if round.TagList.Kinds[0].Label != "Genre" || !round.TagList.Kinds[0].Words[0].Starter || round.TagList.Kinds[0].Words[0].Count != 0 {
		t.Fatalf("genre row = %+v", round.TagList.Kinds[0])
	}
	// From the name matches the whole list, starter words included, and
	// still never inside a longer word (R13).
	from := map[string][]string{}
	for _, row := range round.Batch.Rows {
		from[row.ID] = row.FromName
	}
	if !reflect.DeepEqual(from["Trap Beat"], []string{"beat"}) || len(from["Heartbeat"]) != 0 {
		t.Fatalf("from the name = %v", from)
	}
	// A Base whose field declares no kinds answers as before: no list, and a
	// new Base's names turn nothing on (R4).
	plain := roundOf(t, s, scope)
	if plain.TagList != nil {
		t.Fatalf("a field without kinds carries a list: %+v", plain.TagList)
	}
	for _, row := range plain.Batch.Rows {
		if len(row.FromName) != 0 {
			t.Fatalf("%s from the name = %v without kinds", row.ID, row.FromName)
		}
	}
}

func TestTagList_TagsInUseSitUnderTheirKindInTheBasesSpelling(t *testing.T) {
	s, scope := seedRoundLibrary(t, []roundSong{{"a", "A/a", 1}, {"b", "A/b", 2}, {"c", "A/c", 3}})
	if _, err := s.CommitBulkFields(scope, storeEntries(t, s, scope, "a", "b"), addTags("HipHop", "for-sam"), "k1", "owner"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CommitBulkFields(scope, storeEntries(t, s, scope, "c"), addTags("Lo Fi"), "k2", "owner"); err != nil {
		t.Fatal(err)
	}
	view := roundByKind(t, s, scope).TagList
	rows := listRows(view)
	if rows[0] != "genre: HipHop r&b pop rock electronic house ambient jazz" || rows[3] != "other: for-sam Lo Fi" {
		t.Fatalf("rows = %q", rows)
	}
	if hip := view.Kinds[0].Words[0]; hip.Count != 2 || !hip.Starter {
		t.Fatalf("HipHop = %+v", hip)
	}
	if other := view.Kinds[3]; other.Label != "" || other.Words[0].Count != 2 || other.Words[1].Count != 1 {
		t.Fatalf("Other = %+v (most used first, labelled by the page)", other)
	}
	// The owner's list read carries the same list.
	page, err := s.QueryFolderSections(scope, Search{TagsField: "tags", TagKinds: musicKinds()})
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(listRows(page.TagList), rows) {
		t.Fatalf("page list = %q, round list = %q", listRows(page.TagList), rows)
	}
	if plain, err := s.QueryFolderSections(scope, Search{TagsField: "tags"}); err != nil || plain.TagList != nil {
		t.Fatalf("a read without kinds carries a list: %+v (%v)", plain.TagList, err)
	}
}

func TestTagList_TheOwnersRecordMovesAndRemovesWords(t *testing.T) {
	s, scope := seedRoundLibrary(t, []roundSong{{"a", "A/a", 1}})
	if _, err := s.CommitBulkFields(scope, storeEntries(t, s, scope, "a"), addTags("house", "for-sam"), "k1", "owner"); err != nil {
		t.Fatal(err)
	}
	setTagList(t, s, scope, &TagList{Revision: 3,
		Words:   []TagListWord{{Value: "for-sam", Kind: "type"}, {Value: "jazz", Kind: "mood"}, {Value: "drill", Kind: "genre"}, {Value: "gone", Kind: "nosuchkind"}},
		Removed: []string{"pop", "house"}})
	view := roundByKind(t, s, scope).TagList
	want := []string{
		// pop removed and in no song; house removed but in use, so it stays
		// (R7); jazz moved to Mood; drill added after the starter words.
		"genre: hiphop r&b rock electronic house ambient drill",
		"type: beat song instrumental remix cover sketch for-sam",
		"mood: dark melodic upbeat chill heavy jazz",
		// A word under a kind the release no longer declares sits under Other.
		"other: gone",
	}
	if got := listRows(view); !reflect.DeepEqual(got, want) || view.Revision != 3 {
		t.Fatalf("rows = %q (revision %d), want %q", got, view.Revision, want)
	}
}

func TestTagList_AWordTypedAtAKindsPlusIsRecordedWhenSaved(t *testing.T) {
	s, scope := seedRoundLibrary(t, []roundSong{{"a", "A/a", 1}, {"b", "A/b", 2}})
	first := storeEntries(t, s, scope, "a", "b")
	result, err := s.CommitBulkFieldsByKind(scope, first, addTags("Drill"),
		[]TagListAdd{{Value: "Drill", Kind: "genre"}}, musicKinds(), "plus-1", "owner")
	if err != nil || len(result.Updated) != 2 {
		t.Fatalf("result = %+v, err = %v", result, err)
	}
	view := roundByKind(t, s, scope).TagList
	if listRows(view)[0] != "genre: hiphop r&b pop rock electronic house ambient jazz Drill" || view.Revision != 1 {
		t.Fatalf("rows = %q (revision %d)", listRows(view), view.Revision)
	}
	// A replay records nothing more.
	if _, err := s.CommitBulkFieldsByKind(scope, first, addTags("Drill"),
		[]TagListAdd{{Value: "Drill", Kind: "genre"}}, musicKinds(), "plus-1", "owner"); err != nil {
		t.Fatal(err)
	}
	if roundByKind(t, s, scope).TagList.Revision != 1 {
		t.Fatal("a replay changed the list")
	}

	// A word that already lives under another kind is used and stays where it
	// is (R17).
	if _, err := s.CommitBulkFieldsByKind(scope, storeEntries(t, s, scope, "a"), addTags("dark"),
		[]TagListAdd{{Value: "dark", Kind: "genre"}}, musicKinds(), "plus-2", "owner"); err != nil {
		t.Fatal(err)
	}
	if view := roundByKind(t, s, scope).TagList; listRows(view)[2] != "mood: dark melodic upbeat chill heavy" || view.Revision != 1 {
		t.Fatalf("dark moved: %q (revision %d)", listRows(view), view.Revision)
	}
	if tags := storeTags(t, s, scope, "a"); !reflect.DeepEqual(tags, []string{"Drill", "dark"}) {
		t.Fatalf("a's tags = %v", tags)
	}

	// A starter word the owner removed comes back under the row it was typed
	// at (R18): its own kind, or another.
	setTagList(t, s, scope, &TagList{Revision: 5, Words: []TagListWord{{Value: "Drill", Kind: "genre"}}, Removed: []string{"jazz", "sketch"}})
	if _, err := s.CommitBulkFieldsByKind(scope, storeEntries(t, s, scope, "b"), addTags("jazz", "sketch"),
		[]TagListAdd{{Value: "jazz", Kind: "genre"}, {Value: "sketch", Kind: "mood"}}, musicKinds(), "plus-3", "owner"); err != nil {
		t.Fatal(err)
	}
	view = roundByKind(t, s, scope).TagList
	want := []string{
		"genre: hiphop r&b pop rock electronic house ambient jazz Drill",
		"type: beat song instrumental remix cover",
		"mood: dark melodic upbeat chill heavy sketch",
	}
	if got := listRows(view); !reflect.DeepEqual(got, want) || view.Revision != 6 {
		t.Fatalf("rows = %q (revision %d), want %q", got, view.Revision, want)
	}
	doc, _ := s.Read(scope)
	if len(doc.TagList.Removed) != 0 {
		t.Fatalf("removed = %v, want none", doc.TagList.Removed)
	}
}

func TestTagList_AWordNoSongGotIsNotRecorded(t *testing.T) {
	s, scope := seedRoundLibrary(t, []roundSong{{"a", "A/a", 1}})
	stale := storeEntries(t, s, scope, "a")
	if _, err := s.CommitBulkFields(scope, stale, addTags("chill"), "k1", "owner"); err != nil {
		t.Fatal(err)
	}
	result, err := s.CommitBulkFieldsByKind(scope, stale, addTags("drill"),
		[]TagListAdd{{Value: "drill", Kind: "genre"}}, musicKinds(), "plus-stale", "owner")
	if err != nil || len(result.Skipped) != 1 {
		t.Fatalf("result = %+v, err = %v", result, err)
	}
	if doc, _ := s.Read(scope); doc.TagList != nil {
		t.Fatalf("list = %+v, want none", doc.TagList)
	}
}

func TestTagList_TypedWordRefusals(t *testing.T) {
	s, scope := seedRoundLibrary(t, []roundSong{{"a", "A/a", 1}})
	for name, test := range map[string]struct {
		adds  []TagListAdd
		kinds *projecttemplates.ProjectCardTagKinds
		patch FieldsPatch
	}{
		"a word the write does not add": {adds: []TagListAdd{{Value: "drill", Kind: "genre"}}, kinds: musicKinds(), patch: addTags("chill")},
		"a kind not declared":           {adds: []TagListAdd{{Value: "drill", Kind: "era"}}, kinds: musicKinds(), patch: addTags("drill")},
		"Other has no plus":             {adds: []TagListAdd{{Value: "drill", Kind: "other"}}, kinds: musicKinds(), patch: addTags("drill")},
		"a Base without kinds":          {adds: []TagListAdd{{Value: "drill", Kind: "genre"}}, patch: addTags("drill")},
		"not a stored tag":              {adds: []TagListAdd{{Value: "#drill", Kind: "genre"}}, kinds: musicKinds(), patch: addTags("drill")},
		"a word twice":                  {adds: []TagListAdd{{Value: "drill", Kind: "genre"}, {Value: "Drill", Kind: "type"}}, kinds: musicKinds(), patch: addTags("drill")},
		"a remove":                      {adds: []TagListAdd{{Value: "drill", Kind: "genre"}}, kinds: musicKinds(), patch: removeTags("drill")},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := s.CommitBulkFieldsByKind(scope, storeEntries(t, s, scope, "a"), test.patch, test.adds, test.kinds, "refused-"+name, "owner")
			if !errors.Is(err, ErrConflict) {
				t.Fatalf("err = %v, want a conflict", err)
			}
		})
	}
	if doc, _ := s.Read(scope); doc.TagList != nil || len(doc.Entries[0].Fields.Extra) != 0 {
		t.Fatal("a refused write changed something")
	}
}

func TestTagList_ARecordOutsideTheBoundsIsCorrupt(t *testing.T) {
	for name, list := range map[string]*TagList{
		"revision 0":         {Revision: 0, Words: []TagListWord{{Value: "drill", Kind: "genre"}}},
		"a word twice":       {Revision: 1, Words: []TagListWord{{Value: "drill", Kind: "genre"}, {Value: "DRILL", Kind: "type"}}},
		"not a stored tag":   {Revision: 1, Words: []TagListWord{{Value: " drill", Kind: "genre"}}},
		"a bad kind":         {Revision: 1, Words: []TagListWord{{Value: "drill", Kind: "Genre"}}},
		"removed twice":      {Revision: 1, Removed: []string{"pop", "Pop"}},
		"too many removed":   {Revision: 1, Removed: make([]string, maxTagListRemoved+1)},
		"a removed non-word": {Revision: 1, Removed: []string{""}},
	} {
		if list.valid() {
			t.Errorf("%s: valid", name)
		}
	}
	if !(*TagList)(nil).valid() || !(&TagList{Revision: 1, Words: []TagListWord{{Value: "for sam", Kind: "other"}}}).valid() {
		t.Fatal("a sound record is refused")
	}
}
