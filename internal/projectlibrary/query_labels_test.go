package projectlibrary

import (
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// A plugin page the owner granted the Home's tags reads each row's tags, in
// the same rows, order and pages as an agent's Query, and nothing else of the
// owner's read: no folder label, section, workspace id, tagging-round mark or
// tags-in-use count.
func TestQueryLabels_CarriesRowTagsAndNothingElseOfTheOwnersRead(t *testing.T) {
	r, scope, entries := bulkFixture(t)
	if _, err := r.library.CommitBulkFields(scope, freshEntries(t, r, scope, entries[0].ID), addTags("ambient", "hiphop"), "r-1", "owner"); err != nil {
		t.Fatal(err)
	}
	labels, err := r.library.QueryLabels(scope, Search{PageSize: 50, TagsField: "tags"})
	if err != nil {
		t.Fatal(err)
	}
	plain, err := r.library.Query(scope, Search{PageSize: 50})
	if err != nil {
		t.Fatal(err)
	}
	if len(labels.Rows) < 2 || !slices.Equal(rowIDs(labels.Rows), rowIDs(plain.Rows)) || labels.NextCursor != plain.NextCursor {
		t.Fatalf("labels rows = %v, plain rows = %v", rowIDs(labels.Rows), rowIDs(plain.Rows))
	}
	// Page by page it is the same walk: the same row and the same cursor at
	// every step, so a cursor from one read continues the other.
	labelsCursor, plainCursor := "", ""
	for step := range plain.Rows {
		labelsPage, err := r.library.QueryLabels(scope, Search{PageSize: 1, Cursor: labelsCursor, TagsField: "tags"})
		if err != nil {
			t.Fatal(err)
		}
		plainPage, err := r.library.Query(scope, Search{PageSize: 1, Cursor: plainCursor})
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(rowIDs(labelsPage.Rows), rowIDs(plainPage.Rows)) || labelsPage.NextCursor != plainPage.NextCursor ||
			(labelsPage.NextCursor == "") != (step == len(plain.Rows)-1) {
			t.Fatalf("step %d: labels %v then %q, plain %v then %q", step,
				rowIDs(labelsPage.Rows), labelsPage.NextCursor, rowIDs(plainPage.Rows), plainPage.NextCursor)
		}
		labelsCursor, plainCursor = labelsPage.NextCursor, plainPage.NextCursor
	}
	tagged := 0
	for index, row := range labels.Rows {
		if row.ProjectLocation != nil || row.FolderSection != nil || row.FolderLabel != "" || row.WorkspaceID != "" || row.TagsPassed {
			t.Fatalf("a labels row carries more of the owner's read: %+v", row)
		}
		if row.Group != plain.Rows[index].Group {
			t.Fatalf("group %q, Query names %q", row.Group, plain.Rows[index].Group)
		}
		if row.ID == entries[0].ID {
			if !reflect.DeepEqual(row.Tags, []string{"ambient", "hiphop"}) {
				t.Fatalf("tags = %v", row.Tags)
			}
			tagged++
		} else if len(row.Tags) != 0 {
			t.Fatalf("an untagged song carries tags: %+v", row)
		}
	}
	if tagged != 1 || len(labels.Tags) != 0 || labels.Untagged != 0 || labels.Group != "" || labels.Groups != nil {
		t.Fatalf("labels page = tagged %d, tags in use %v, untagged %d, group %q", tagged, labels.Tags, labels.Untagged, labels.Group)
	}

	// Without the Home's tags field no row has tags.
	none, err := r.library.QueryLabels(scope, Search{PageSize: 50})
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range none.Rows {
		if len(row.Tags) != 0 {
			t.Fatalf("a row carries tags without the Home's tags field: %+v", row)
		}
	}
	// It never groups: headings are the owner's read.
	if _, err := r.library.QueryLabels(scope, Search{PageSize: 50, Group: GroupTags, TagsField: "tags"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("grouped labels error = %v, want ErrConflict", err)
	}
	// And naming the field does not make an agent's Query carry tags.
	agent, err := r.library.Query(scope, Search{PageSize: 50, TagsField: "tags"})
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range agent.Rows {
		if len(row.Tags) != 0 {
			t.Fatalf("an agent row carries tags: %+v", row)
		}
	}
}

// The group a labels row names is the one folder a confirmed reading files the
// song under: that folder's name alone, never a path, and nothing until the
// owner confirms the reading.
func TestQueryLabels_NamesTheConfirmedGroupByItsFolderNameAlone(t *testing.T) {
	r, scope, root := readingLibrary(t)
	groups := func() map[string]string {
		t.Helper()
		page, err := r.library.QueryLabels(scope, Search{PageSize: 50, TagsField: "tags"})
		if err != nil {
			t.Fatal(err)
		}
		named := map[string]string{}
		for _, row := range page.Rows {
			if row.ProjectLocation != nil || row.FolderSection != nil || row.FolderLabel != "" || row.WorkspaceID != "" {
				t.Fatalf("a labels row carries more of the owner's read: %+v", row)
			}
			if strings.ContainsAny(row.Group, `/\`) {
				t.Fatalf("%s: group %q is a path", row.Name, row.Group)
			}
			named[row.Name] = row.Group
		}
		return named
	}
	saved := suggestReading(t, r, scope, root, "s1", SuggestedRuling{Branch: "Albums", Verdict: VerdictKept, GroupLevel: 1})
	if got := groups(); got["One"] != "" || got["Three"] != "" {
		t.Fatalf("an unconfirmed reading named a group: %+v", got)
	}
	confirmAll(t, r, scope, root, saved, "c1")
	got := groups()
	if got["One"] != "Blue" || got["Two"] != "Blue" || got["Three"] != "Red" || got["Loose"] != "" {
		t.Fatalf("groups = %+v", got)
	}
}
