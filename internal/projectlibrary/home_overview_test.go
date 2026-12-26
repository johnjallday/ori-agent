package projectlibrary

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestHomeOverviewReportsLinkedFoldersBeforeListingAndOnlyOffersLiveFormats(t *testing.T) {
	now := time.Now()
	doc := Document{Roots: []Root{{ID: "here"}, {ID: "gone", RevokedAt: &now}}}
	state := &workspace.AssistantProgramState{}
	view := func() HomeOverview { return homeOverview(doc, state, nil, false, nil) }
	if v := view(); v.LinkedFolders != 1 || v.Total != 0 || len(v.ListedFormats) != 0 {
		t.Fatalf("empty link %+v", v)
	}
	doc.Entries = []Entry{{ID: "song", Observations: []Observation{{RootID: "here", Availability: "available", Format: "reaper", FileModifiedAt: now}}}}
	if v := view(); !v.ListedFormats["reaper"] {
		t.Fatalf("missing format %+v", v)
	}
	state.ProjectLibraryInactiveRoots = []string{"here"}
	if v := view(); v.LinkedFolders != 0 || v.ListedFormats["reaper"] || v.Total != 1 {
		t.Fatalf("inactive source offered tools or lost history %+v", v)
	}
}

// Linked, listed and kept are three counts, and a folder that was never
// listed, listed in part or failed to list is never told as an empty one.
func TestHomeOverviewCountsListedSongsAndHowEachFolderWasListed(t *testing.T) {
	now := time.Now()
	doc := Document{
		Roots: []Root{{ID: "done"}, {ID: "new"}, {ID: "part"}, {ID: "stopped"}, {ID: "busy"}, {ID: "cut"}, {ID: "review"}, {ID: "gone", RevokedAt: &now}},
		Scans: []Scan{
			{RootID: "done", Status: "failed"}, {RootID: "done", Status: "complete"},
			{RootID: "part", Status: "partial"}, {RootID: "stopped", Status: "complete"},
			{RootID: "stopped", Status: "interrupted"}, {RootID: "busy", Status: "running", StartedAt: time.Now()},
			{RootID: "cut", Status: "running", StartedAt: processStartedAt.Add(-time.Second)}, // Ori stopped meanwhile
			{RootID: "gone", Status: "failed"},
		},
		Entries: []Entry{
			{ID: "live", Observations: []Observation{{RootID: "done", Availability: "available"}}},
			// Its folder's later, complete listing did not find it.
			{ID: "missing", Observations: []Observation{{RootID: "done", Availability: "unavailable"}}},
			{ID: "both", Observations: []Observation{{RootID: "gone"}, {RootID: "part"}}},
			{ID: "kept", Observations: []Observation{{RootID: "gone"}}},
			{ID: "waiting", Observations: []Observation{{RootID: "review"}}},
		},
	}
	state := &workspace.AssistantProgramState{ProjectLibraryInactiveRoots: []string{"review"}}
	v := homeOverview(doc, state, nil, false, nil)
	if v.LinkedFolders != 6 || v.Total != 5 || v.Listed != 2 {
		t.Fatalf("counts %+v", v)
	}
	if want := (OverviewFolders{Unlisted: 1, Listing: 1, Partial: 1, Failed: 2, NeedsReview: 1}); v.Folders != want {
		t.Fatalf("folders %+v, want %+v", v.Folders, want)
	}
}

func TestHomeOverviewRanksOnlyOwnerEvidenceAndKeepsFocusSeparate(t *testing.T) {
	state := &workspace.AssistantProgramState{}
	choices := []projecttemplates.HomeSuggestion{
		{Evidence: "open_goal", Action: "recap"},
		{Evidence: "no_active", Action: "choose_active"},
		{Evidence: "recap", Action: "plan_session"},
		{Evidence: "priority", Action: "plan_session"},
		{Evidence: "next_action", Action: "plan_session"},
		{Evidence: "active", Action: "plan_session"},
		{Evidence: "details_available", Action: "review_details"},
	}
	now := time.Now()
	doc := Document{Roots: []Root{{ID: "root", Path: "/private/never-emit"}}}
	for i := 0; i < 8; i++ {
		id := fmt.Sprintf("draft-%d", i)
		doc.Entries = append(doc.Entries, Entry{ID: id, Fields: Fields{DisplayName: id, Extra: map[string][]string{"personal": {"do not export"}}}, Observations: []Observation{{RootID: "root", Availability: "available", FileModifiedAt: now.Add(time.Duration(i) * time.Hour)}}})
	}
	view := func() HomeOverview { return homeOverview(doc, state, choices, true, nil) }
	recent := view()
	if recent.Total != 8 || recent.Active != 0 || len(recent.Projects) != 5 || recent.Projects[0].ID != "draft-7" || len(recent.Offers) != 2 || recent.Offers[0].Action != "choose_active" || recent.Offers[0].Project != nil {
		t.Fatalf("recent save implied a priority: %+v", recent)
	}
	state.ProjectLibraryInactiveRoots = []string{"root"}
	if v := view(); len(v.Projects) != 0 || v.Total != 8 {
		t.Fatalf("disconnected folder supplied a save date or lost records: %+v", v)
	}
	state.ProjectLibraryInactiveRoots = nil
	state.SongDetailsOfferDismissedAt = &now
	doc.Entries[0].Fields.Status = "active"
	doc.Entries[2].Fields.Status = "active"
	if v := view(); len(v.Offers) != 1 || v.Offers[0].Evidence != "active" || v.Offers[0].Project.ID != "draft-0" {
		t.Fatalf("save or dismissed offer used: %+v", v)
	}
	zero := 0
	doc.Entries[2].Fields.Priority = &zero
	if v := view(); v.Offers[0].Evidence != "priority" || v.Offers[0].Project.ID != "draft-2" {
		t.Fatalf("explicit zero priority lost: %+v", v)
	}
	doc.Sessions = []StudioSession{
		{ID: "a", State: "accepted", EntryID: "draft-0", UpdatedAt: now, Recap: "Cut the ending", Next: "Reread the closing paragraph", Blockers: []string{"private blocker"}},
		{ID: "b", State: "reviewed", EntryID: "draft-2", UpdatedAt: now.Add(time.Hour), Recap: "unconfirmed text"},
	}
	v := view()
	if len(v.Offers) != 1 || v.Offers[0].Evidence != "recap" || v.Offers[0].Session.Next != "Reread the closing paragraph" || v.Offers[0].Project.NextAction != "" {
		t.Fatalf("recap overwrote project next action or was ignored: %+v", v)
	}
	data, _ := json.Marshal(v)
	for _, forbidden := range []string{"unconfirmed text", "do not export", "private blocker", "never-emit"} {
		if strings.Contains(string(data), forbidden) {
			t.Errorf("leaked %q", forbidden)
		}
	}
	choices[2], choices[3] = choices[3], choices[2]
	if v := view(); v.Offers[0].Evidence != "priority" || v.Offers[0].Session != nil {
		t.Fatal("package ordering ignored")
	}
	doc.Sessions = append(doc.Sessions, StudioSession{ID: "c", EntryID: "draft-3", State: "accepted", TimeMinutes: 30, Goal: "Rewrite a paragraph", UpdatedAt: now})
	v = view()
	if v.Offers[0].Action != "recap" || v.Offers[0].Project.ID != "draft-3" || v.Offers[0].Session.Minutes != 30 || v.Active != 2 || doc.Entries[3].Fields.Status != "" {
		t.Fatalf("session focus leaked into active status: %+v", v)
	}
}

// A paused Base is not a new one: songs on hold are counted, and a song is on
// the Map only through the verified link the song list reads, never a catalog
// record that merely names a workspace.
func TestHomeOverviewCountsHeldSongsAndMapsOnlyVerifiedLinks(t *testing.T) {
	state := &workspace.AssistantProgramState{}
	doc := Document{Roots: []Root{{ID: "root", Path: "/songs"}}, Entries: []Entry{
		{ID: "a", Fields: Fields{DisplayName: "A", Status: "active"}, Link: &ExactLink{WorkspaceID: "ws-a"}},
		{ID: "b", Fields: Fields{DisplayName: "B", Status: "on_hold"}, Link: &ExactLink{WorkspaceID: "ws-b"}},
		{ID: "c", Fields: Fields{DisplayName: "C", Status: "on_hold"}},
	}}
	unverified := homeOverview(doc, state, nil, false, nil)
	if unverified.Held != 2 || unverified.Active != 1 || len(unverified.Projects) != 1 || unverified.Projects[0].OnMap {
		t.Fatalf("held count or unverified link: %+v", unverified)
	}
	verified := homeOverview(doc, state, nil, false, func(entry Entry, roots map[string]Root, inactive map[string]bool, factsOn bool) SearchRow {
		row := catalogRow(entry, roots, inactive, "", factsOn)
		if entry.Link != nil && entry.Link.WorkspaceID == "ws-a" {
			row.Connection = "connected"
		}
		return row
	})
	if !verified.Projects[0].OnMap || verified.Projects[0].ID != "a" {
		t.Fatalf("verified link not on the Map: %+v", verified)
	}
}

func TestHomeOverviewIsReadOnlyAndScoped(t *testing.T) {
	ws, scope := libraryHome(t)
	store := NewStore(ws)
	initializeLibrary(t, store, scope)
	before, _ := ws.Get(scope.HomeID)
	view, err := store.HomeOverview(scope, nil, false)
	if err != nil || len(view.Projects) != 0 || len(view.Offers) != 0 {
		t.Fatalf("empty: %+v %v", view, err)
	}
	after, _ := ws.Get(scope.HomeID)
	if after.Version != before.Version {
		t.Fatal("view mutated library")
	}
	scope.OwnerUserID = "somebody-else"
	if _, err := store.HomeOverview(scope, nil, false); err == nil {
		t.Fatal("foreign owner")
	}
}
