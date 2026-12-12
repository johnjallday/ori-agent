package projectlibrary

import (
	"errors"
	"reflect"
	"testing"
)

// Edit list (tags-by-kind 3.0): each change is the list's own, checked
// against its revision, and never touches a song's tags.

func editList(t *testing.T, s *Store, scope Scope, edit TagListEdit, key string) TagListEditResult {
	t.Helper()
	result, err := s.EditTagList(scope, "tags", musicKinds(), edit, key, "owner")
	if err != nil {
		t.Fatalf("%s %q: %v", edit.Action, edit.Value, err)
	}
	return result
}

func fieldsRevisions(t *testing.T, s *Store, scope Scope) map[string]int64 {
	t.Helper()
	doc, err := s.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	revisions := map[string]int64{}
	for _, entry := range doc.Entries {
		revisions[entry.ID] = entry.Fields.Revision
	}
	return revisions
}

func TestEditTagList_AddRemoveMoveAndRestore(t *testing.T) {
	s, scope := seedRoundLibrary(t, []roundSong{{"a", "A/a", 1}, {"b", "A/b", 2}, {"c", "A/c", 3}})
	if _, err := s.CommitBulkFields(scope, storeEntries(t, s, scope, "a", "b", "c"), addTags("house", "for-sam"), "k1", "owner"); err != nil {
		t.Fatal(err)
	}
	songs := fieldsRevisions(t, s, scope)

	added := editList(t, s, scope, TagListEdit{Action: TagListActionAdd, Value: "#Drill", Kind: "genre"}, "e1")
	if added.Refused != "" || added.Value != "Drill" || added.List.Revision != 1 ||
		listRows(added.List)[0] != "genre: hiphop r&b pop rock electronic house ambient jazz Drill" {
		t.Fatalf("add = %+v rows %q", added, listRows(added.List))
	}
	// Already there, and under another kind: refused, nothing written (R23).
	if here := editList(t, s, scope, TagListEdit{Action: TagListActionAdd, Value: "drill", Kind: "genre", IfRevision: 1}, "e2"); here.Refused != TagListRefusedHere || here.List.Revision != 1 {
		t.Fatalf("add again = %+v", here)
	}
	if elsewhere := editList(t, s, scope, TagListEdit{Action: TagListActionAdd, Value: "Dark", Kind: "genre", IfRevision: 1}, "e3"); elsewhere.Refused != TagListRefusedElsewhere ||
		elsewhere.Kind != "mood" || elsewhere.Value != "dark" || elsewhere.List.Revision != 1 {
		t.Fatalf("add elsewhere = %+v", elsewhere)
	}

	// Remove a starter word no song holds: gone, and it stays gone (R24).
	removed := editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "jazz", IfRevision: 1}, "e4")
	if removed.Refused != "" || removed.Kind != "genre" || removed.List.Revision != 2 ||
		listRows(removed.List)[0] != "genre: hiphop r&b pop rock electronic house ambient Drill" {
		t.Fatalf("remove = %+v rows %q", removed, listRows(removed.List))
	}
	// Undo puts it back where it was.
	restored := editList(t, s, scope, TagListEdit{Action: TagListActionRestore, Value: "jazz", Kind: "genre", IfRevision: 2}, "e5")
	if listRows(restored.List)[0] != "genre: hiphop r&b pop rock electronic house ambient jazz Drill" || restored.List.Revision != 3 {
		t.Fatalf("restore = %q (revision %d)", listRows(restored.List), restored.List.Revision)
	}

	// A word songs hold stays, and the line can say how many (R25).
	inUse := editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "HOUSE", IfRevision: 3}, "e6")
	if inUse.Refused != TagListRefusedInUse || inUse.Count != 3 || inUse.Value != "house" || inUse.List.Revision != 3 {
		t.Fatalf("remove in use = %+v", inUse)
	}

	// Move: from Other to a kind, a starter word to Other (R26).
	moved := editList(t, s, scope, TagListEdit{Action: TagListActionMove, Value: "for-sam", Kind: "type", IfRevision: 3}, "e7")
	if listRows(moved.List)[1] != "type: beat song instrumental remix cover sketch for-sam" || len(moved.List.Kinds) != 3 {
		t.Fatalf("move to Type = %q", listRows(moved.List))
	}
	moved = editList(t, s, scope, TagListEdit{Action: TagListActionMove, Value: "beat", Kind: TagListOther, IfRevision: 4}, "e8")
	if listRows(moved.List)[1] != "type: song instrumental remix cover sketch for-sam" || listRows(moved.List)[3] != "other: beat" {
		t.Fatalf("move to Other = %q", listRows(moved.List))
	}
	// And back to its own kind: in its starter place again.
	moved = editList(t, s, scope, TagListEdit{Action: TagListActionMove, Value: "beat", Kind: "type", IfRevision: 5}, "e9")
	if listRows(moved.List)[1] != "type: beat song instrumental remix cover sketch for-sam" || len(moved.List.Kinds) != 3 {
		t.Fatalf("move back = %q", listRows(moved.List))
	}
	if missing := editList(t, s, scope, TagListEdit{Action: TagListActionMove, Value: "nope", Kind: "type", IfRevision: 6}, "e10"); missing.Refused != TagListRefusedMissing {
		t.Fatalf("move a word not on the list = %+v", missing)
	}

	// Removing the owner's own word drops it without recording a removal.
	editList(t, s, scope, TagListEdit{Action: TagListActionRemove, Value: "drill", IfRevision: 6}, "e11")
	doc, _ := s.Read(scope)
	if len(doc.TagList.Removed) != 0 || doc.TagList.Revision != 7 {
		t.Fatalf("list after = %+v", doc.TagList)
	}
	for _, word := range doc.TagList.Words {
		if TagKey(word.Value) == "drill" {
			t.Fatal("drill is still placed")
		}
	}
	// No change to the list touched a song (R22).
	if after := fieldsRevisions(t, s, scope); !reflect.DeepEqual(after, songs) {
		t.Fatalf("songs' fields revisions %v, before %v", after, songs)
	}
	if tags := storeTags(t, s, scope, "a"); !reflect.DeepEqual(tags, []string{"house", "for-sam"}) {
		t.Fatalf("a's tags = %v", tags)
	}
}

func TestEditTagList_AStaleEditIsRefusedAndARetryChangesNothingMore(t *testing.T) {
	s, scope := seedRoundLibrary(t, []roundSong{{"a", "A/a", 1}})
	editList(t, s, scope, TagListEdit{Action: TagListActionAdd, Value: "drill", Kind: "genre"}, "first")
	before, _ := s.Read(scope)
	// Another tab or computer read revision 0.
	_, err := s.EditTagList(scope, "tags", musicKinds(), TagListEdit{Action: TagListActionRemove, Value: "jazz", IfRevision: 0}, "stale", "owner")
	if !errors.Is(err, ErrTagListChanged) {
		t.Fatalf("stale edit err = %v", err)
	}
	// A retry of the first change replays.
	replay := editList(t, s, scope, TagListEdit{Action: TagListActionAdd, Value: "drill", Kind: "genre"}, "first")
	after, _ := s.Read(scope)
	if !replay.Replay || after.Revision != before.Revision || after.TagList.Revision != 1 {
		t.Fatalf("replay = %+v; document %d→%d, list %d", replay, before.Revision, after.Revision, after.TagList.Revision)
	}
	// A refusal writes nothing either.
	editList(t, s, scope, TagListEdit{Action: TagListActionAdd, Value: "dark", Kind: "genre", IfRevision: 1}, "refused")
	if again, _ := s.Read(scope); again.Revision != before.Revision {
		t.Fatalf("a refusal wrote the document: %d→%d", before.Revision, again.Revision)
	}
}

func TestEditTagList_Refusals(t *testing.T) {
	s, scope := seedRoundLibrary(t, []roundSong{{"a", "A/a", 1}})
	for name, edit := range map[string]TagListEdit{
		"an unknown action":       {Action: "rename", Value: "drill", Kind: "genre"},
		"add to Other":            {Action: TagListActionAdd, Value: "drill", Kind: TagListOther},
		"add to an unknown kind":  {Action: TagListActionAdd, Value: "drill", Kind: "era"},
		"move to an unknown kind": {Action: TagListActionMove, Value: "jazz", Kind: "era"},
		"not a tag":               {Action: TagListActionAdd, Value: "a,b", Kind: "genre"},
		"a negative revision":     {Action: TagListActionRemove, Value: "jazz", IfRevision: -1},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := s.EditTagList(scope, "tags", musicKinds(), edit, "k-"+name, "owner"); !errors.Is(err, ErrConflict) {
				t.Fatalf("err = %v, want a conflict", err)
			}
		})
	}
	if _, err := s.EditTagList(scope, "tags", nil, TagListEdit{Action: TagListActionAdd, Value: "drill", Kind: "genre"}, "no-kinds", "owner"); !errors.Is(err, ErrConflict) {
		t.Fatalf("a field without kinds: %v", err)
	}
	if doc, _ := s.Read(scope); doc.TagList != nil {
		t.Fatalf("a refused request wrote the list: %+v", doc.TagList)
	}
}
