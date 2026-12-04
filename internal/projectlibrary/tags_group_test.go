package projectlibrary

import (
	"errors"
	"testing"
)

// home-songs-style 3.0: Group by the Home's tags. One heading per tag, A to
// Z with its count, HeadingNone last; a song sits under each of its tags.
func TestTagGroups_HeadingsCountsAndOverlap(t *testing.T) {
	r, scope, entries := bulkFixture(t)
	a, b, c := entries[0].ID, entries[1].ID, entries[2].ID
	if _, err := r.library.CommitBulkFields(scope, freshEntries(t, r, scope, a, b), addTags("hiphop"), "g-1", "owner"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.library.CommitBulkFields(scope, freshEntries(t, r, scope, b, c), addTags("Beat"), "g-2", "owner"); err != nil {
		t.Fatal(err)
	}
	query := Search{PageSize: 50, Group: GroupTags, TagsField: "tags", Sort: "name"}
	page, err := r.library.QueryFolderSections(scope, query)
	if err != nil {
		t.Fatal(err)
	}
	if page.Group != GroupTags || len(page.Groups) != 3 || page.Groups[0].Label != "Beat" || page.Groups[0].Count != 2 ||
		page.Groups[1].Label != "hiphop" || page.Groups[1].Count != 2 || page.Groups[2].ID != HeadingNone || page.Groups[2].Count != 1 {
		t.Fatalf("groups = %+v", page.Groups)
	}
	for _, group := range page.Groups {
		if !headingID.MatchString(group.ID) {
			t.Fatalf("heading id %q is not a heading id", group.ID)
		}
	}
	if page.Total != 4 {
		t.Fatalf("total %d: the list still has four songs, b under two headings", page.Total)
	}
	// The first heading's songs, then the named one's; b is in both.
	if page.Heading != page.Groups[0].ID || len(page.Rows) != 2 {
		t.Fatalf("first heading rows = %s %+v", page.Heading, page.Rows)
	}
	query.Heading = page.Groups[1].ID
	hiphop, err := r.library.QueryFolderSections(scope, query)
	if err != nil || len(hiphop.Rows) != 2 {
		t.Fatalf("hiphop rows = %+v %v", hiphop.Rows, err)
	}
	inBoth := 0
	for _, row := range append(page.Rows, hiphop.Rows...) {
		if row.ID == b {
			inBoth++
		}
	}
	if inBoth != 2 {
		t.Fatalf("b shown %d times, want under both of its tags", inBoth)
	}
	// A song to show opens the first heading, in heading order, that holds it.
	show := Search{PageSize: 50, Group: GroupTags, TagsField: "tags", Song: a}
	shown, err := r.library.QueryFolderSections(scope, show)
	if err != nil || shown.Heading != page.Groups[1].ID {
		t.Fatalf("song heading = %s (%v), want hiphop's", shown.Heading, err)
	}
	if tagHeadingID("HipHop") != tagHeadingID("#hiphop") || tagHeadingID("hiphop") == tagHeadingID("beat") {
		t.Fatal("heading ids do not follow the tag's sameness")
	}
}

// A hand-edited library with two spellings of one tag shows one heading,
// named as most of its songs spell it.
func TestTagGroups_TwoSpellingsAreOneHeading(t *testing.T) {
	r, scope, entries := bulkFixture(t)
	setHumanFields(t, r, scope, entries[0].ID, Fields{Extra: map[string][]string{"tags": {"Beat"}}})
	setHumanFields(t, r, scope, entries[1].ID, Fields{Extra: map[string][]string{"tags": {"Beat"}}})
	setHumanFields(t, r, scope, entries[2].ID, Fields{Extra: map[string][]string{"tags": {"BEAT"}}})
	page, err := r.library.QueryFolderSections(scope, Search{PageSize: 50, Group: GroupTags, TagsField: "tags"})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Groups) != 2 || page.Groups[0].Label != "Beat" || page.Groups[0].Count != 3 {
		t.Fatalf("groups = %+v", page.Groups)
	}
	if uses := page.Tags; len(uses) != 1 || uses[0] != (TagUse{Value: "Beat", Count: 3}) {
		t.Fatalf("tags in use = %+v", uses)
	}
}

// No song has a tag: one heading. A Home without a tags field, and an agent's
// search, cannot group by tags.
func TestTagGroups_NoneAndRefusals(t *testing.T) {
	r, scope, _ := bulkFixture(t)
	page, err := r.library.QueryFolderSections(scope, Search{PageSize: 50, Group: GroupTags, TagsField: "tags"})
	if err != nil || len(page.Groups) != 1 || page.Groups[0].ID != HeadingNone || page.Groups[0].Count != 4 {
		t.Fatalf("no tags: %+v %v", page.Groups, err)
	}
	if _, err := r.library.QueryFolderSections(scope, Search{PageSize: 50, Group: GroupTags}); !errors.Is(err, ErrConflict) {
		t.Fatalf("grouped by tags the Home does not declare: %v", err)
	}
	if _, err := r.library.Query(scope, Search{PageSize: 50, Group: GroupTags, TagsField: "tags"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("an agent's search grouped: %v", err)
	}
}
