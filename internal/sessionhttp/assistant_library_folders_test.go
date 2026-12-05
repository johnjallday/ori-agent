package sessionhttp

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// home-songs-folders: the Songs list's foot line, the picture of one linked
// folder after the move, and the press that moves the ticked folders through
// the Files side's mover.

// fakeFolderMover stands in for Files: it says why a move cannot run, and runs
// the move it is handed by calling draw, as the real mover does under its lock.
type fakeFolderMover struct {
	unable  string
	before  func()
	calls   []fakeFolderMove
	refusal error
}

type fakeFolderMove struct {
	owner, dirID, identity, requestID string
	move                              workspace.LinkedFolderMove
}

func (f *fakeFolderMover) LinkedMoveUnable(*http.Request, string, string) string { return f.unable }

func (f *fakeFolderMover) MoveLinkedFolders(_ *http.Request, owner, dirID, identity, requestID string,
	draw func() (workspace.LinkedFolderMove, error)) (workspace.LinkedMoveAnswer, error) {
	if f.refusal != nil {
		return workspace.LinkedMoveAnswer{}, f.refusal
	}
	if f.before != nil {
		f.before()
	}
	move, err := draw()
	if err != nil {
		return workspace.LinkedMoveAnswer{}, err
	}
	f.calls = append(f.calls, fakeFolderMove{owner, dirID, identity, requestID, move})
	return workspace.LinkedMoveAnswer{MoveID: "move-1", Moved: len(move.Items), Total: len(move.Items), DestinationLabel: move.Label}, nil
}

// foldersHome is a Home whose one linked folder, anchored by a station, holds
// four loose songs saved in two years and one older version the owner
// confirmed in a review, and an album of one.
func foldersHome(t *testing.T) (*Handler, *workspace.InMemoryStore, *workspace.Workspace, *fakeFolderMover) {
	t.Helper()
	handler, store, home := songDetailsHome(t)
	state := home.GetAssistantProgramState()
	scope := projectlibrary.Scope{OwnerUserID: home.OwnerUserID, HomeID: home.ID, ProviderID: state.Key.PluginID, ProgramID: state.Key.ProgramID}
	library := handler.assistantLibraryStore() // songDetailsHome started its library
	// Roots are saved in the resolved spelling a station's anchor is read in.
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	station := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Music Projects"})
	station.ID, station.OwnerUserID, station.Kind, station.ParentID = "folders-station", home.OwnerUserID, "group", home.ID
	station.DirectoryReferences = []workspace.DirectoryReference{{ID: "folders-anchor", WorkspaceID: station.ID, Name: "Music Projects",
		Path: dir, CreatedAt: now, UpdatedAt: now}}
	station.SharedData = map[string]any{workspace.AnchorDirectoryReferenceIDKey: "folders-anchor"}
	if err := store.Save(station); err != nil {
		t.Fatal(err)
	}
	if err := store.Update(home.ID, func(ws *workspace.Workspace) error {
		state := ws.GetAssistantProgramState()
		var doc projectlibrary.Document
		if err := json.Unmarshal(state.ProjectLibrary, &doc); err != nil {
			return err
		}
		doc.Roots = []projectlibrary.Root{{ID: "music", Path: dir, FileIdentity: "root-id", Revision: 1, ApprovedAt: now}}
		doc.Scans = []projectlibrary.Scan{{ID: "scan-music", RootID: "music", RootRevision: 1, RootDigest: strings.Repeat("0", 64),
			ResultDigest: strings.Repeat("0", 64), Status: "complete", StartedAt: now, FinishedAt: &now}}
		reading := projectlibrary.FolderReading{SchemaVersion: 1, RootID: "music", Revision: 1}
		songs := []struct {
			folder string
			year   int
		}{{"Albums/One/Track", 2022}, {"Song A", 2024}, {"Song B", 2024}, {"Song C", 2025}, {"Song D", 2025}, {"Song D v1", 2025}}
		for i, song := range songs {
			saved := time.Date(song.year, 6, 1+i, 12, 0, 0, 0, time.UTC)
			doc.Entries = append(doc.Entries, projectlibrary.Entry{ID: fmt.Sprintf("e%d", i), Revision: 1,
				Fields: projectlibrary.Fields{DisplayName: song.folder[strings.LastIndex(song.folder, "/")+1:]},
				Observations: []projectlibrary.Observation{{RootID: "music", RelativeFolder: song.folder, FileIdentity: "id-" + song.folder,
					Format: "reaper", Alternates: []string{"song.rpp"}, Availability: "available", ScanID: "scan-music",
					ScannedAt: now, FileModifiedAt: saved}}})
			switch {
			case song.folder == "Song D v1":
				reading.Rulings = append(reading.Rulings, projectlibrary.Ruling{Branch: song.folder, Verdict: projectlibrary.VerdictLeftOut,
					Reason: projectlibrary.ReasonBackup, SuggestedBy: "Ori", ConfirmedAt: now})
			case !strings.Contains(song.folder, "/"):
				reading.Pins = append(reading.Pins, projectlibrary.ReadingPin{Branch: song.folder, Kind: "kept", At: now})
			}
		}
		doc.Readings = []projectlibrary.FolderReading{reading}
		doc.Revision++
		encoded, err := json.Marshal(doc)
		if err != nil {
			return err
		}
		state.ProjectLibrary = encoded
		ws.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := library.Read(scope); err != nil {
		t.Fatalf("the seeded Home is not a valid document: %v", err)
	}
	mover := &fakeFolderMover{}
	handler.SetLinkedFolderMover(mover)
	return handler, store, home, mover
}

func foldersCall(t *testing.T, handler http.HandlerFunc, method, target, homeID, body string) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	response := httptest.NewRecorder()
	handler(response, assistantProgramRequest(method, target, homeID, body))
	var answer map[string]any
	_ = json.Unmarshal(response.Body.Bytes(), &answer)
	return response, answer
}

func TestFoldersMatch_TheFootLineCountsWhatWouldMoveAndSaysWhyItCannot(t *testing.T) {
	handler, _, home, mover := foldersHome(t)
	response, answer := foldersCall(t, handler.GetAssistantLibraryFoldersMatch, http.MethodGet, "/folders/match?time_zone=UTC", home.ID, "")
	if response.Code != http.StatusOK || response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("%d %s", response.Code, response.Body)
	}
	folders := answer["folders"].([]any)
	if len(folders) != 1 || folders[0].(map[string]any)["moves"] != float64(5) || folders[0].(map[string]any)["unable"] != nil ||
		folders[0].(map[string]any)["label"] == "" || answer["read_only"] != false {
		t.Fatalf("answer = %v", answer)
	}
	if strings.Contains(response.Body.String(), "/") && strings.Contains(response.Body.String(), "Users") {
		t.Fatal("a path reached the page")
	}
	mover.unable = workspace.LinkedMoveNotThisMac
	if _, answer := foldersCall(t, handler.GetAssistantLibraryFoldersMatch, http.MethodGet, "/folders/match", home.ID, ""); answer["folders"].([]any)[0].(map[string]any)["unable"] != "not_this_mac" {
		t.Fatalf("another Mac's page = %v", answer)
	}
	for _, query := range []string{"?root=music", "?time_zone=UTC&time_zone=UTC", "?path=/Users"} {
		if response, _ := foldersCall(t, handler.GetAssistantLibraryFoldersMatch, http.MethodGet, "/folders/match"+query, home.ID, ""); response.Code != http.StatusBadRequest {
			t.Errorf("%s = %d", query, response.Code)
		}
	}
}

func TestFoldersMatch_ThePictureAndAPressThatMovesTheTickedFolders(t *testing.T) {
	handler, store, home, mover := foldersHome(t)
	response, picture := foldersCall(t, handler.GetAssistantLibraryFoldersPicture, http.MethodGet, "/folders/match/picture?root=music&time_zone=UTC", home.ID, "")
	if response.Code != http.StatusOK {
		t.Fatalf("%d %s", response.Code, response.Body)
	}
	dests := picture["destinations"].([]any)
	if len(dests) != 3 || dests[0].(map[string]any)["name"] != "2025" || dests[2].(map[string]any)["name"] != projectlibrary.FoldersOlderName {
		t.Fatalf("destinations = %v", dests)
	}
	if response, _ := foldersCall(t, handler.GetAssistantLibraryFoldersPicture, http.MethodGet, "/folders/match/picture?root=other", home.ID, ""); response.Code != http.StatusNotFound {
		t.Fatalf("another linked folder = %d", response.Code)
	}
	press := func(pictureID string, unticked ...string) (*httptest.ResponseRecorder, map[string]any) {
		body, _ := json.Marshal(map[string]any{"root_id": "music", "picture": pictureID, "time_zone": "UTC", "unticked": append([]string{}, unticked...)})
		return foldersCall(t, handler.PressAssistantLibraryFoldersMatch, http.MethodPost, "/folders/match", home.ID, string(body))
	}
	// A picture the list no longer draws moves nothing.
	if response, answer := press("f_stale"); response.Code != http.StatusConflict || answer["reason"] != "picture_changed" || len(mover.calls) != 0 {
		t.Fatalf("a stale picture = %d %v", response.Code, answer)
	}
	id := picture["id"].(string)
	y2024 := dests[1].(map[string]any)["id"].(string)
	response, answer := press(id, y2024)
	if response.Code != http.StatusOK || answer["moved"] != float64(3) || len(mover.calls) != 1 {
		t.Fatalf("press = %d %s", response.Code, response.Body)
	}
	call := mover.calls[0]
	if call.owner != "folders-station" || call.dirID != "folders-anchor" || call.identity != "root-id" || !strings.HasPrefix(call.requestID, "folders-match-") ||
		call.move.Label != "2025 and Older versions" || len(call.move.Items) != 3 {
		t.Fatalf("mover was handed %+v", call)
	}
	for _, item := range call.move.Items {
		if item.Identity != "id-"+item.From || (item.Into != "2025" && item.Into != projectlibrary.FoldersOlderName) || len(item.Home) == 0 {
			t.Fatalf("item = %+v", item)
		}
	}
	// The same picture and ticks name the same request: the mover answers a
	// second press with the first.
	press(id, y2024)
	if len(mover.calls) != 2 || mover.calls[1].requestID != call.requestID {
		t.Fatalf("a second press named another request: %+v", mover.calls)
	}
	// An unknown tick, or nothing ticked, is refused.
	if response, _ := press(id, "d_unknown"); response.Code != http.StatusBadRequest {
		t.Fatalf("an unknown tick = %d", response.Code)
	}
	all := []string{}
	for _, dest := range dests {
		all = append(all, dest.(map[string]any)["id"].(string))
	}
	if response, _ := press(id, all...); response.Code != http.StatusBadRequest {
		t.Fatalf("nothing ticked = %d", response.Code)
	}
	// The list changes while the press waits for the linked folder's lock:
	// the move is drawn again there, and nothing moves.
	mover.before = func() {
		if err := store.Update(home.ID, func(ws *workspace.Workspace) error {
			state := ws.GetAssistantProgramState()
			var doc projectlibrary.Document
			if err := json.Unmarshal(state.ProjectLibrary, &doc); err != nil {
				return err
			}
			// Song A was replaced on disk and scanned again.
			for i := range doc.Entries {
				if len(doc.Entries[i].Observations) == 1 && doc.Entries[i].Observations[0].RelativeFolder == "Song A" {
					doc.Entries[i].Observations[0].FileIdentity = "id-replaced"
				}
			}
			doc.Revision++
			state.ProjectLibrary, _ = json.Marshal(doc)
			ws.SetAssistantProgramState(state)
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	if response, answer := press(id); response.Code != http.StatusConflict || answer["reason"] != "picture_changed" || len(mover.calls) != 2 {
		t.Fatalf("a list that changed under the press = %d %v", response.Code, answer)
	}
	mover.before = nil
	// The mover's refusal is the page's answer, for the picture as it is now.
	_, fresh := foldersCall(t, handler.GetAssistantLibraryFoldersPicture, http.MethodGet, "/folders/match/picture?root=music&time_zone=UTC", home.ID, "")
	if fresh["id"] == id {
		t.Fatal("a replaced folder left the picture the same")
	}
	mover.refusal = fmt.Errorf("wrapped: %w", projectlibrary.ErrConflict)
	if response, _ := press(fresh["id"].(string)); response.Code != http.StatusBadRequest {
		t.Fatalf("a refused move = %d", response.Code)
	}
}

func TestFoldersMatch_AHomeThatCannotBeWrittenMovesNothing(t *testing.T) {
	handler, _, home, mover := foldersHome(t)
	_, picture := foldersCall(t, handler.GetAssistantLibraryFoldersPicture, http.MethodGet, "/folders/match/picture?root=music&time_zone=UTC", home.ID, "")
	handler.SetInstalledPluginLister(assistantInstalledPluginLister{installed: []plugin.InstalledPlugin{}})
	_, answer := foldersCall(t, handler.GetAssistantLibraryFoldersMatch, http.MethodGet, "/folders/match?time_zone=UTC", home.ID, "")
	if answer["read_only"] != true || answer["folders"].([]any)[0].(map[string]any)["unable"] != FoldersReadOnly {
		t.Fatalf("a read-only Home's line = %v", answer)
	}
	body, _ := json.Marshal(map[string]any{"root_id": "music", "picture": picture["id"], "time_zone": "UTC", "unticked": []string{}})
	response, refused := foldersCall(t, handler.PressAssistantLibraryFoldersMatch, http.MethodPost, "/folders/match", home.ID, string(body))
	if response.Code != http.StatusConflict || refused["reason"] != FoldersReadOnly || len(mover.calls) != 0 {
		t.Fatalf("a read-only Home's press = %d %v", response.Code, refused)
	}
}
