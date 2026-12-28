package projectlibrary

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestLibraryHighlightsAndListedTagRoundShareLiveMatches(t *testing.T) {
	store, scope := seedRoundLibrary(t, []roundSong{
		{"Loose", "Loose", 1}, {"Dawn", "Ambient/Dawn", 30}, {"Dawn v2", "Ambient/Dawn v2", 3},
		{"Mixing Beat", "Desk/Mixing Beat", 4}, {"Heartbeat", "Heartbeat", 9}, {"Track 1", "Track 1", 0}, {"Track 2", "Track 2", 2},
	})
	store.now = func() time.Time { return roundNow }
	field := WordsField{ID: "tags", TagKinds: musicKinds()}
	stages := []projecttemplates.HomeStageLabel{{ID: "mixing", Label: "Mixing"}}
	read := func() *LibraryHighlights {
		v, err := store.OverviewWithLabels(scope, nil, false, field, stages)
		if err != nil || v.Active != 0 || v.Highlights == nil {
			t.Fatalf("unavailable: %+v %v", v, err)
		}
		return v.Highlights
	}
	h := read()
	if h.Suggested != 3 || h.Untagged != 7 || h.Similar != 1 || h.Recent != 5 || len(h.Stages) != 1 || h.Stages[0].Name != "Mixing Beat" || len(h.Pairs) != 1 || len(h.Pairs[0]) != 2 {
		t.Fatalf("highlights: %+v", h)
	}
	round, err := store.ListedTagRound(scope, "tags", musicKinds(), "UTC", roundNow)
	if err != nil || round.Batch == nil || len(round.Batch.Rows) != 2 || !slices.Equal(round.Batch.Rows[0].FromName, []string{"ambient"}) {
		t.Fatalf("name matches should lead: %+v %v", round.Batch, err)
	}
	doc, state, err := store.readSnapshot(scope)
	if err != nil || doc.Revision != 2 {
		t.Fatalf("read wrote to library: %v, %v", doc.Revision, err)
	}
	doc.Entries[1].Fields.Status = "on_hold"
	doc.Entries[1].Fields.Extra = map[string][]string{"tags": {"chill"}}
	doc.Entries[2].TagsPassedAt = &roundNow
	doc.Entries[3].Fields.Stage = "writing"
	doc.Entries[3].Observations[0].Availability = "unavailable"
	doc.Roots[0].Path = "/secret/path/Music"
	h = libraryHighlights(doc, state, field, stages, roundNow)
	encoded, _ := json.Marshal(h)
	if h.Suggested != 0 || h.Untagged != 5 || len(h.Stages) != 0 || strings.Contains(string(encoded), "secret") {
		t.Fatalf("kept decisions: %s", encoded)
	}
	state.ProjectLibraryInactiveRoots = []string{"music"}
	if v := libraryHighlights(doc, state, field, stages, roundNow); v.Untagged+v.Suggested+v.Similar+v.Recent != 0 {
		t.Fatalf("inactive source: %+v", v)
	}
}

func TestLibraryHighlightsUseOnlyWholeWordsAndLiveRootNames(t *testing.T) {
	doc := Document{Roots: []Root{{ID: "music", Path: "/secret/Chill"}}, Entries: []Entry{
		{ID: "one", Fields: Fields{DisplayName: "Heartbeat", Status: "active"}, Observations: []Observation{{RootID: "music", Availability: "available", RelativeFolder: "Heartbeat"}}},
	}}
	state := &workspace.AssistantProgramState{}
	field := WordsField{ID: "tags", TagKinds: musicKinds()}
	if v := libraryHighlights(doc, state, field, nil, roundNow); v.Suggested != 1 {
		t.Fatalf("root label not used: %+v", v)
	}
	for _, stateName := range []string{"revoked_source", "not_scanned", "unavailable"} {
		doc.Entries[0].Observations[0].Availability = stateName
		if got := libraryHighlights(doc, state, field, nil, roundNow); got.Untagged != 0 || got.Suggested != 0 {
			t.Fatalf("unexpected suggestions for %s: %+v", stateName, got)
		}
	}
	doc.Entries[0].Observations[0].Availability = "available"
	doc.Roots[0].RevokedAt = &roundNow
	if v := libraryHighlights(doc, state, field, nil, roundNow); v.Suggested != 0 {
		t.Fatalf("revoked root: %+v", v)
	}
}

func libraryHighlights(doc Document, state *workspace.AssistantProgramState, tags WordsField, stages []projecttemplates.HomeStageLabel, now time.Time) *LibraryHighlights {
	b := newHighlightBuilder(doc, state, tags, stages, now)
	for _, entry := range doc.KeptEntries() {
		b.add(entry, catalogRow(entry, b.labels.views.roots, b.labels.views.inactive, "", false))
	}
	return b.finish()
}

func TestLibraryHighlightsUseTheVerifiedNameShownInTheReview(t *testing.T) {
	doc := Document{Roots: []Root{{ID: "r", Path: "/Music"}}}
	entry := Entry{ID: "song", Observations: []Observation{{RootID: "r", Availability: "available", RelativeFolder: "Ambient Dawn"}}}
	b := newHighlightBuilder(doc, &workspace.AssistantProgramState{}, WordsField{ID: "tags", TagKinds: musicKinds()}, []projecttemplates.HomeStageLabel{{ID: "mixing", Label: "Mixing"}}, roundNow)
	b.add(entry, SearchRow{Name: "Dawn", Stage: "unknown"})
	entry.ID = "alt"
	entry.Observations[0].RelativeFolder = "Untitled"
	b.add(entry, SearchRow{Name: "Dawn v2", Stage: "unknown"})
	entry.ID = "mix"
	b.add(entry, SearchRow{Name: "Mixing", Stage: "unknown"})
	v := b.finish()
	if v.Suggested != 0 || v.Similar != 1 || len(v.Stages) != 1 || v.Stages[0].Name != "Mixing" {
		t.Fatalf("ignored verified names: %+v", v)
	}
}

func TestSongLibraryTagViewsFilterBeforePagingAndRespectDecisions(t *testing.T) {
	store, scope := seedRoundLibrary(t, []roundSong{
		{"A", "A", 1}, {"B", "Ambient/B", 2}, {"C Beat", "C Beat", 3}, {"D Beat", "D Beat", 4},
	})
	query := Search{TagsField: "tags", TagKinds: musicKinds(), TagReview: true, Sort: "name", Direction: "asc", PageSize: 1}
	read := func(view string) SearchPage {
		t.Helper()
		q := query
		q.View = view
		page, err := store.QueryFolderSections(scope, q)
		if err != nil || page.TagReview == nil || page.TagReview.All != 4 {
			t.Fatalf("view %q: %+v %v", view, page, err)
		}
		return page
	}
	page := read("suggested")
	if page.Total != 3 || page.TagReview.Suggested != 3 || page.Untagged != 4 || len(page.Rows) != 1 || page.Rows[0].ID != "B" || !slices.Equal(page.Rows[0].SuggestedTags, []string{"ambient"}) || len(page.Rows[0].Tags) != 0 || page.NextCursor == "" {
		t.Fatalf("expected a folder suggestion and no saved tags: %+v", page)
	}
	query.Cursor = page.NextCursor
	page = read("suggested")
	if len(page.Rows) != 1 || page.Rows[0].ID != "C Beat" || !slices.Equal(page.Rows[0].SuggestedTags, []string{"beat"}) {
		t.Fatalf("next page: %+v", page)
	}
	query.Cursor = ""
	query.PageSize = 10
	pass := true
	result, err := store.CommitBulkFields(scope, []BulkFieldsEntry{
		{EntryID: "B", Pass: &pass},
		{EntryID: "C Beat", Tags: &TagsPatch{ID: "tags", Add: []string{"chill"}}},
	}, FieldsPatch{}, "inline-review", "owner")
	if err != nil || len(result.Updated) != 2 {
		t.Fatalf("review: %+v %v", result, err)
	}
	if page = read("suggested"); page.Total != 1 || page.TagReview.Suggested != 1 || page.Rows[0].ID != "D Beat" {
		t.Fatalf("suggestions: %+v", page)
	}
	if page = read("untagged"); page.Total != 3 || page.Untagged != 3 || page.Rows[1].ID != "B" || len(page.Rows[1].SuggestedTags) != 0 || !page.Rows[1].TagsPassed {
		t.Fatalf("untagged: %+v", page)
	}
	query.Text = "C Beat"
	if page = read("all"); page.Total != 1 || page.TagReview.Suggested != 1 || len(page.Rows[0].SuggestedTags) != 0 || !slices.Equal(page.Rows[0].Tags, []string{"chill"}) {
		t.Fatalf("search: %+v", page)
	}
	query.Text = ""
	query.Group = GroupFolder
	if page = read("suggested"); page.Total != 1 || len(page.Rows) != 1 || len(page.Rows[0].SuggestedTags) != 1 {
		t.Fatalf("grouped: %+v", page)
	}
}

func TestSongLibrarySuggestionsAreOwnerOnly(t *testing.T) {
	store, scope := seedRoundLibrary(t, []roundSong{{"A Beat", "A Beat", 1}})
	for _, read := range []func(Scope, Search) (SearchPage, error){store.Query, store.QueryLabels, store.QueryFolderSections} {
		query := Search{TagsField: "tags", TagKinds: musicKinds()}
		page, err := read(scope, query)
		if err != nil || page.TagReview != nil || len(page.Rows) != 1 || len(page.Rows[0].SuggestedTags) != 0 {
			t.Fatalf("leaked hints: %+v %v", page, err)
		}
		for _, view := range []string{"suggested", "untagged"} {
			query.View = view
			if _, err = read(scope, query); err != ErrConflict {
				t.Fatalf("view %s without music authority: %v", view, err)
			}
		}
	}
	for _, read := range []func(Scope, Search) (SearchPage, error){store.Query, store.QueryLabels} {
		if _, err := read(scope, Search{View: "suggested", TagsField: "tags", TagReview: true}); err != ErrConflict {
			t.Fatalf("owner view on a non-owner read: %v", err)
		}
	}
}
