package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A Home's Songs list sorts and filters by the number columns its declared
// tree shows (home-songs-list B6–B8): the roots read names the columns, and a
// search accepts a sort and ranges only for those.

func columnsHome(t *testing.T, tree bool) (*Handler, *workspace.InMemoryStore, *workspace.Workspace) {
	t.Helper()
	var handler *Handler
	var store *workspace.InMemoryStore
	var station *workspace.Workspace
	if tree {
		handler, store, station = fileTreeHome(t, nil)
	} else {
		handler, store, station = songDetailsHome(t)
	}
	handler.currentUserID = func(context.Context) (string, error) { return station.OwnerUserID, nil }
	state := station.GetAssistantProgramState()
	scope := projectlibrary.Scope{OwnerUserID: station.OwnerUserID, HomeID: station.ID,
		ProviderID: state.Key.PluginID, ProgramID: state.Key.ProgramID}
	// An initialized library, as CommitInitialize writes one: the fixture's own
	// pin and roster edits make a fresh initialization review stale, and the
	// columns are what this test is about.
	now := time.Now().UTC().Truncate(time.Second)
	doc := projectlibrary.Document{SchemaVersion: projectlibrary.SchemaVersion, OwnerUserID: scope.OwnerUserID,
		HomeID: scope.HomeID, ProviderID: scope.ProviderID, ProgramID: scope.ProgramID, Revision: 1,
		Operations: []projectlibrary.OperationReceipt{{Key: "columns-init", Action: "initialize",
			Digest: strings.Repeat("0", 64), ConsequenceID: scope.HomeID, Revision: 1, RecordedAt: now}}}
	doc.Roots = append(doc.Roots, projectlibrary.Root{ID: "songs", Path: t.TempDir(), FileIdentity: "songs", Revision: 1, ApprovedAt: now})
	doc.Scans = append(doc.Scans, projectlibrary.Scan{ID: "listed", RootID: "songs", RootRevision: 1,
		RootDigest: strings.Repeat("0", 64), ResultDigest: strings.Repeat("0", 64), Status: "complete", StartedAt: now, FinishedAt: &now})
	song := func(id string, tempo float64) projectlibrary.Entry {
		observed := projectlibrary.Observation{RootID: "songs", RelativeFolder: id, FileIdentity: "folder:" + id, Format: "reaper",
			Alternates: []string{id + ".rpp"}, Availability: "available", ScanID: "listed", ScannedAt: now, FileModifiedAt: now}
		if tempo > 0 {
			observed.Facts = &projectlibrary.ObservedFacts{SongFacts: projectlibrary.SongFacts{TempoBPM: tempo, TrackCount: 4},
				ReadFrom: projectlibrary.FactsSource{File: id + ".rpp", Identity: "file:" + id, Size: 10, ModifiedAt: now}}
		}
		return projectlibrary.Entry{ID: id, Revision: 1, Fields: projectlibrary.Fields{DisplayName: id},
			Observations: []projectlibrary.Observation{observed}}
	}
	doc.Entries = append(doc.Entries, song("slow", 90), song("fast", 130), song("unread", 0))
	doc.Revision++
	encoded, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Update(station.ID, func(home *workspace.Workspace) error {
		state := home.GetAssistantProgramState()
		state.ProjectLibrary = encoded
		home.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return handler, store, station
}

func rootsColumns(t *testing.T, handler *Handler, homeID string) string {
	t.Helper()
	response := httptest.NewRecorder()
	handler.ListAssistantLibraryRoots(response, assistantProgramRequest(http.MethodGet, "/library/roots", homeID, ""))
	if response.Code != http.StatusOK {
		t.Fatalf("roots: %d %s", response.Code, response.Body)
	}
	var body struct {
		Columns []filesTreeColumn `json:"columns"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, column := range body.Columns {
		ids = append(ids, column.ID+"="+column.Kind+":"+column.Label)
	}
	return strings.Join(ids, ",")
}

func searchColumns(t *testing.T, handler *Handler, homeID, query string) (int, []string) {
	t.Helper()
	response := httptest.NewRecorder()
	handler.SearchAssistantLibrary(response, assistantProgramRequest(http.MethodGet, "/library/projects?"+query, homeID, ""))
	if response.Code != http.StatusOK {
		return response.Code, nil
	}
	var page projectlibrary.SearchPage
	if err := json.Unmarshal(response.Body.Bytes(), &page); err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, row := range page.Rows {
		ids = append(ids, row.ID)
	}
	return response.Code, ids
}

func TestLibraryColumns_TheDeclaredTreesNumberColumnsSortAndRange(t *testing.T) {
	handler, store, station := columnsHome(t, true)
	if err := workspace.NewSongDetailsConsents(store).Grant(station.ID, "offer"); err != nil {
		t.Fatal(err)
	}
	if got := rootsColumns(t, handler, station.ID); got != "last_saved=last_saved:Last saved,tempo_bpm=tempo:Tempo,length_seconds=length:Length,track_count=track_count:Tracks" {
		t.Fatalf("columns = %s", got)
	}
	for _, tc := range []struct{ query, want string }{
		{"sort=tempo_bpm&direction=asc", "slow,fast,unread"},
		{"sort=tempo_bpm&direction=desc", "fast,slow,unread"},
		{"min_tempo_bpm=100&folder_sections=1", "fast"},
		{"max_tempo_bpm=100", "slow"},
		{"min_tempo_bpm=80&max_tempo_bpm=140&sort=name", "fast,slow"},
	} {
		code, ids := searchColumns(t, handler, station.ID, tc.query)
		if code != http.StatusOK || strings.Join(ids, ",") != tc.want {
			t.Errorf("%s: %d %v, want %s", tc.query, code, ids, tc.want)
		}
	}
	for _, query := range []string{"min_bpm=1", "min_tempo_bpm=fast", "min_track_names=1", "min_tempo_bpm=1&min_tempo_bpm=2"} {
		if code, _ := searchColumns(t, handler, station.ID, query); code != http.StatusBadRequest {
			t.Errorf("%s: %d, want 400", query, code)
		}
	}
	for _, query := range []string{"min_tempo_bpm=140&max_tempo_bpm=100", "min_tempo_bpm=-1", "sort=tempo_varies"} {
		if code, _ := searchColumns(t, handler, station.ID, query); code == http.StatusOK {
			t.Errorf("%s was accepted", query)
		}
	}
}

func TestLibraryColumns_WithTheSwitchOffOrNoTreeOnlyLastSaved(t *testing.T) {
	handler, _, station := columnsHome(t, true) // song details never switched on
	if got := rootsColumns(t, handler, station.ID); got != "last_saved=last_saved:Last saved" {
		t.Fatalf("columns with the switch off = %s", got)
	}
	for _, query := range []string{"sort=tempo_bpm", "min_tempo_bpm=1"} {
		if code, _ := searchColumns(t, handler, station.ID, query); code != http.StatusBadRequest {
			t.Errorf("%s with the column hidden: %d, want 400", query, code)
		}
	}
	handler, _, station = columnsHome(t, false)
	if got := rootsColumns(t, handler, station.ID); got != "last_saved=last_saved:Last saved" {
		t.Fatalf("columns without a tree = %s", got)
	}
	if code, ids := searchColumns(t, handler, station.ID, "sort=last_saved&direction=asc"); code != http.StatusOK || len(ids) != 3 {
		t.Fatalf("last saved sort without a tree: %d %v", code, ids)
	}
}
