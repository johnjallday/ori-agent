package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func readFilesSongs(t *testing.T, handler *Handler, homeID, query string) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	response := httptest.NewRecorder()
	handler.GetHomeFilesSongs(response, assistantProgramRequest(http.MethodGet, "/files-songs"+query, homeID, ""))
	var body map[string]any
	if response.Code == http.StatusOK {
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
	}
	return response, body
}

// home-songs-first A1, A9: a Home whose release declares a tree answers with a
// page of its songs in the tree's opening sort, never cached.
func TestFilesSongs_ADeclaredTreeListsItsSongs(t *testing.T) {
	handler, _, station := fileTreeHome(t, nil)
	response, body := readFilesSongs(t, handler, station.ID, "")
	if response.Code != http.StatusOK {
		t.Fatalf("%d %s", response.Code, response.Body)
	}
	if response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("cache = %q", response.Header().Get("Cache-Control"))
	}
	if _, ok := body["items"].([]any); !ok {
		t.Fatalf("items = %v", body)
	}
	sort := body["sort"].(map[string]any)
	if sort["column"] != "last_saved" || sort["direction"] != "desc" {
		t.Fatalf("opening sort = %v", sort)
	}
}

// A9 with R14: a sheet column hidden while the song-details switch is off is
// read in name order, and says so; an unknown sort or parameter is refused.
func TestFilesSongs_SortsOnlyByAShownColumn(t *testing.T) {
	handler, store, station := fileTreeHome(t, nil)
	if _, body := readFilesSongs(t, handler, station.ID, "?sort=tempo_bpm&direction=desc"); body["sort"].(map[string]any)["column"] != "name" {
		t.Fatalf("a hidden column sorted the songs: %v", body["sort"])
	}
	if err := workspace.NewSongDetailsConsents(store).Grant(station.ID, "offer"); err != nil {
		t.Fatal(err)
	}
	if _, body := readFilesSongs(t, handler, station.ID, "?sort=tempo_bpm&direction=desc"); body["sort"].(map[string]any)["column"] != "tempo_bpm" {
		t.Fatalf("a shown column did not sort the songs: %v", body["sort"])
	}
	for _, query := range []string{"?sort=priority", "?sort=name&direction=up", "?path=/Users", "?sort=name&sort=name"} {
		if response, _ := readFilesSongs(t, handler, station.ID, query); response.Code != http.StatusBadRequest {
			t.Errorf("%s = %d", query, response.Code)
		}
	}
	if response, _ := readFilesSongs(t, handler, station.ID, "?cursor=not-a-cursor"); response.Code != http.StatusConflict {
		t.Errorf("a stale cursor = %d", response.Code)
	}
}

// A15 and Files elsewhere: a Home whose plugin is off, or that declares no
// tree, has no song list, and another person never reads one.
func TestFilesSongs_NoTreeNoList(t *testing.T) {
	for name, mutate := range map[string]func(*plugin.InstalledPlugin){
		"plugin turned off": func(installed *plugin.InstalledPlugin) { installed.Enabled = false },
		"no tree declared":  func(installed *plugin.InstalledPlugin) { installed.WorkspaceSurfaces.Dashboard = nil },
	} {
		t.Run(name, func(t *testing.T) {
			handler, _, station := fileTreeHome(t, mutate)
			if response, _ := readFilesSongs(t, handler, station.ID, ""); response.Code != http.StatusNotFound {
				t.Fatalf("%d %s", response.Code, response.Body)
			}
		})
	}
	handler, _, station := fileTreeHome(t, nil)
	handler.currentUserID = func(context.Context) (string, error) { return "someone-else", nil }
	if response, _ := readFilesSongs(t, handler, station.ID, ""); response.Code != http.StatusNotFound {
		t.Fatalf("another person = %d", response.Code)
	}
}
