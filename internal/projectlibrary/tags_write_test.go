package projectlibrary

import (
	"errors"
	"reflect"
	"testing"
)

func addTags(tags ...string) FieldsPatch {
	return FieldsPatch{Tags: &TagsPatch{ID: "tags", Add: tags}}
}

func removeTags(tags ...string) FieldsPatch {
	return FieldsPatch{Tags: &TagsPatch{ID: "tags", Remove: tags}}
}

func setTags(tags ...string) FieldsPatch {
	return FieldsPatch{Tags: &TagsPatch{ID: "tags", Set: &tags}}
}

func freshEntries(t *testing.T, r *Roots, scope Scope, ids ...string) []BulkFieldsEntry {
	t.Helper()
	doc, err := r.library.Read(scope)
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

func tagsOf(t *testing.T, r *Roots, scope Scope, id string) []string {
	t.Helper()
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	entry, _ := entryByID(doc, id)
	return entry.Fields.Extra["tags"]
}

// The one write behind the pane and the bar adds and removes only tags: a
// song's Key and Mix notes stay; a tag it holds is not added twice; removing
// its last tag leaves no tags field.
func TestTagsWrite_AddRemoveAndKeepTheOtherFields(t *testing.T) {
	r, scope, entries := bulkFixture(t)
	song := entries[0].ID
	setHumanFields(t, r, scope, song, Fields{NextAction: "Bounce", Extra: map[string][]string{"key": {"F minor"}, "mix_notes": {"More air"}}})
	result, err := r.library.CommitBulkFields(scope, freshEntries(t, r, scope, song), addTags("  #hiphop ", "beat"), "t-1", "owner")
	if err != nil || len(result.Updated) != 1 || !reflect.DeepEqual(result.Updated[0].Fields.Extra["tags"], []string{"hiphop", "beat"}) {
		t.Fatalf("add: %+v %v", result, err)
	}
	if _, err := r.library.CommitBulkFields(scope, freshEntries(t, r, scope, song), addTags("melodic", "BEAT"), "t-2", "owner"); err != nil {
		t.Fatal(err)
	}
	if got := tagsOf(t, r, scope, song); !reflect.DeepEqual(got, []string{"hiphop", "beat", "melodic"}) {
		t.Fatalf("tags = %v, want the same tag once, in the order added", got)
	}
	doc, _ := r.library.Read(scope)
	entry, _ := entryByID(doc, song)
	if entry.Fields.Extra["key"][0] != "F minor" || entry.Fields.Extra["mix_notes"][0] != "More air" ||
		entry.Fields.NextAction != "Bounce" || entry.Fields.Source != "reviewed_user" {
		t.Fatalf("fields after the tags: %+v", entry.Fields)
	}
	if _, err := r.library.CommitBulkFields(scope, freshEntries(t, r, scope, song), removeTags("BEAT", "hiphop", "melodic"), "t-3", "owner"); err != nil {
		t.Fatal(err)
	}
	doc, _ = r.library.Read(scope)
	entry, _ = entryByID(doc, song)
	if _, has := entry.Fields.Extra["tags"]; has || len(entry.Fields.Extra) != 2 {
		t.Fatalf("after removing every tag: %+v", entry.Fields.Extra)
	}
}

// "HIPHOP" joins "hiphop" as the Home first spelled it; a skipped song keeps
// its say; changing every song with a tag may change its capitals; Set (Undo)
// puts back exactly what is given.
func TestTagsWrite_KeepsTheHomesSpellingAndSetRestores(t *testing.T) {
	r, scope, entries := bulkFixture(t)
	a, b, c, d := entries[0].ID, entries[1].ID, entries[2].ID, entries[3].ID
	if _, err := r.library.CommitBulkFields(scope, freshEntries(t, r, scope, a), addTags("HipHop"), "s-1", "owner"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.library.CommitBulkFields(scope, freshEntries(t, r, scope, b), addTags("hiphop", "beat"), "s-2", "owner"); err != nil {
		t.Fatal(err)
	}
	if got := tagsOf(t, r, scope, b); !reflect.DeepEqual(got, []string{"HipHop", "beat"}) {
		t.Fatalf("b = %v, want the first spelling", got)
	}
	// Re-typing the capitals on every song that holds the tag changes them.
	if _, err := r.library.CommitBulkFields(scope, freshEntries(t, r, scope, a, b), addTags("HIPHOP"), "s-3", "owner"); err != nil {
		t.Fatal(err)
	}
	if got := tagsOf(t, r, scope, a); got[0] != "HipHop" {
		t.Fatalf("a = %v: adding a tag a song holds keeps it as it is", got)
	}
	// A stale song keeps its say: c and d get the Home's spelling.
	stale := freshEntries(t, r, scope, a, c, d)
	stale[0].IfFieldsRevision--
	result, err := r.library.CommitBulkFields(scope, stale, addTags("hiphop"), "s-4", "owner")
	if err != nil || len(result.Skipped) != 1 || result.Skipped[0].Reason != BulkSkipRevisionChanged {
		t.Fatalf("stale: %+v %v", result, err)
	}
	if got := tagsOf(t, r, scope, c); !reflect.DeepEqual(got, []string{"HipHop"}) {
		t.Fatalf("c = %v, want the Home's spelling", got)
	}
	doc, _ := r.library.Read(scope)
	if uses := doc.TagUses("tags"); len(uses) != 2 || uses[0] != (TagUse{Value: "HipHop", Count: 4}) || uses[1] != (TagUse{Value: "beat", Count: 1}) {
		t.Fatalf("uses = %+v", uses)
	}
	// Undo's Set puts back each song's exact earlier tags, none included.
	if _, err := r.library.CommitBulkFields(scope, freshEntries(t, r, scope, b), setTags("beat"), "s-5", "owner"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.library.CommitBulkFields(scope, freshEntries(t, r, scope, c), setTags(), "s-6", "owner"); err != nil {
		t.Fatal(err)
	}
	if got := tagsOf(t, r, scope, b); !reflect.DeepEqual(got, []string{"beat"}) {
		t.Fatalf("b after Set = %v", got)
	}
	if got := tagsOf(t, r, scope, c); got != nil {
		t.Fatalf("c after an empty Set = %v", got)
	}
}

// A song that would hold more than eight tags is skipped with its reason;
// the others in the same request are updated.
func TestTagsWrite_ASongWithEightTagsIsSkipped(t *testing.T) {
	r, scope, entries := bulkFixture(t)
	full, other := entries[0].ID, entries[1].ID
	if _, err := r.library.CommitBulkFields(scope, freshEntries(t, r, scope, full), addTags("a", "b", "c", "d", "e", "f", "g", "h"), "f-1", "owner"); err != nil {
		t.Fatal(err)
	}
	result, err := r.library.CommitBulkFields(scope, freshEntries(t, r, scope, full, other), addTags("i"), "f-2", "owner")
	if err != nil || len(result.Updated) != 1 || result.Updated[0].EntryID != other ||
		len(result.Skipped) != 1 || result.Skipped[0] != (BulkFieldsSkipped{EntryID: full, Reason: BulkSkipTooManyTags}) {
		t.Fatalf("result = %+v %v", result, err)
	}
	// The receipt with its new reason replays.
	replay, err := r.library.CommitBulkFields(scope, []BulkFieldsEntry{{EntryID: full, IfFieldsRevision: 1}, {EntryID: other, IfFieldsRevision: 0}}, addTags("i"), "f-2", "owner")
	if err != nil || !replay.Replay || len(replay.Skipped) != 1 || replay.Skipped[0].Reason != BulkSkipTooManyTags {
		t.Fatalf("replay = %+v %v", replay, err)
	}
}

func TestTagsWrite_Refusals(t *testing.T) {
	r, scope, entries := bulkFixture(t)
	song := freshEntries(t, r, scope, entries[0].ID)
	set := []string{"a"}
	for name, patch := range map[string]FieldsPatch{
		"too long":     addTags("abcdefghijklmnopqrstuvwxyzabcdefg"),
		"a comma":      addTags("hip,hop"),
		"control":      addTags("hip\x01hop"),
		"only spaces":  addTags("   "),
		"nothing":      {Tags: &TagsPatch{ID: "tags"}},
		"bad id":       {Tags: &TagsPatch{ID: "Tags", Add: []string{"a"}}},
		"set with add": {Tags: &TagsPatch{ID: "tags", Add: []string{"b"}, Set: &set}},
		"with extra":   {Tags: &TagsPatch{ID: "tags", Add: []string{"a"}}, Extra: &map[string][]string{"key": {"F"}}},
		"nine added":   addTags("a", "b", "c", "d", "e", "f", "g", "h", "i"),
		"nine set":     setTags("a", "b", "c", "d", "e", "f", "g", "h", "i"),
	} {
		if _, err := r.library.CommitBulkFields(scope, song, patch, "refuse-"+name, "owner"); !errors.Is(err, ErrConflict) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if BulkPatchAllowed(FieldsPatch{Extra: &map[string][]string{"key": {"F"}}}) || !BulkPatchAllowed(addTags("a")) ||
		!BulkPatchAllowed(FieldsPatch{Tags: &TagsPatch{ID: "tags", Remove: []string{"a"}}, Stage: text("mixing")}) {
		t.Fatal("bulk patch admission")
	}
	// Adding the same tag twice in one request is one tag.
	result, err := r.library.CommitBulkFields(scope, song, addTags("beat", "#Beat"), "dup", "owner")
	if err != nil || !reflect.DeepEqual(result.Updated[0].Fields.Extra["tags"], []string{"beat"}) {
		t.Fatalf("duplicate add: %+v %v", result, err)
	}
	// The selected song edited in another tab since the pane read it.
	if stale, err := r.library.CommitBulkFields(scope, song, addTags("melodic"), "stale-pane", "owner"); err != nil ||
		len(stale.Skipped) != 1 || stale.Skipped[0].Reason != BulkSkipRevisionChanged {
		t.Fatalf("stale pane: %+v %v", stale, err)
	}
}

// The owner's list carries each song's tags and the tags in use over the
// whole Home (not the filtered rows), most used first; an agent's search and
// a read without the Home's tags field carry neither.
func TestTagReads_RowsAndUsesOverTheWholeHome(t *testing.T) {
	r, scope, entries := bulkFixture(t)
	ids := []string{entries[0].ID, entries[1].ID, entries[2].ID}
	if _, err := r.library.CommitBulkFields(scope, freshEntries(t, r, scope, ids[0], ids[1]), addTags("hiphop"), "r-1", "owner"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.library.CommitBulkFields(scope, freshEntries(t, r, scope, ids[2]), addTags("ambient", "hiphop"), "r-2", "owner"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.library.CommitBulkFields(scope, freshEntries(t, r, scope, ids[2]), FieldsPatch{Status: text("active")}, "r-3", "owner"); err != nil {
		t.Fatal(err)
	}
	page, err := r.library.QueryFolderSections(scope, Search{PageSize: 50, TagsField: "tags", Status: "active"})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Rows) != 1 || !reflect.DeepEqual(page.Rows[0].Tags, []string{"ambient", "hiphop"}) {
		t.Fatalf("rows = %+v", page.Rows)
	}
	if len(page.Tags) != 2 || page.Tags[0] != (TagUse{Value: "hiphop", Count: 3}) || page.Tags[1] != (TagUse{Value: "ambient", Count: 1}) {
		t.Fatalf("tags in use = %+v", page.Tags)
	}
	agent, err := r.library.Query(scope, Search{PageSize: 50, TagsField: "tags"})
	if err != nil || len(agent.Tags) != 0 {
		t.Fatalf("agent tags = %+v %v", agent.Tags, err)
	}
	for _, row := range agent.Rows {
		if len(row.Tags) != 0 {
			t.Fatalf("an agent row carries tags: %+v", row)
		}
	}
	plain, err := r.library.QueryFolderSections(scope, Search{PageSize: 50})
	if err != nil || len(plain.Tags) != 0 {
		t.Fatalf("no tags field: %+v %v", plain.Tags, err)
	}
}
