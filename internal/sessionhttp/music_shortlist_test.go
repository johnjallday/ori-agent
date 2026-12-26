package sessionhttp

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// musicBaseWithSongs is the reviewed Music Base listing two songs, "alpha" in a
// linked folder and "gone" in one the owner unlinked. It writes the records a
// listing would have saved; no folder exists.
func musicBaseWithSongs(t *testing.T) (*Handler, *workspace.InMemoryStore, *workspace.Workspace) {
	t.Helper()
	handler, store, station := songDetailsHomeFor(t, musicProviderID, musicProgramID)
	if err := store.Update(station.ID, func(ws *workspace.Workspace) error {
		state := ws.GetAssistantProgramState()
		songs := `"roots":[{"id":"here","path":"/Music","file_identity":"a","revision":1,"approved_at":"2026-12-01T00:00:00Z"},` +
			`{"id":"old","path":"/Old","file_identity":"b","revision":1,"approved_at":"2026-12-01T00:00:00Z","revoked_at":"2026-12-02T00:00:00Z"}],` +
			`"scans":[{"id":"s","root_id":"here","root_revision":1,"root_digest":"` + strings.Repeat("0", 64) + `","result_digest":"` + strings.Repeat("0", 64) +
			`","status":"complete","started_at":"2026-12-01T00:00:00Z","finished_at":"2026-12-01T00:00:00Z"}],`
		// The Base already lists the fixture's own connected project.
		document := strings.Replace(string(state.ProjectLibrary), `"entries":[`,
			`"entries":[`+songRecord("alpha", "here")+`,`+songRecord("gone", "old")+`,`, 1)
		state.ProjectLibrary = []byte("{" + songs + strings.TrimPrefix(document, "{"))
		ws.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if doc, err := handler.assistantLibraryStore().Read(musicScope(station)); err != nil || len(doc.Entries) != 3 {
		t.Fatalf("fixture: %+v %v", doc, err)
	}
	return handler, store, station
}

func musicScope(station *workspace.Workspace) projectlibrary.Scope {
	return projectlibrary.Scope{OwnerUserID: station.OwnerUserID, HomeID: station.ID, ProviderID: musicProviderID, ProgramID: musicProgramID}
}

func songRecord(id, root string) string {
	return `{"id":"` + id + `","revision":1,"fields":{"display_name":"` + id + `","revision":0},"observations":[{"root_id":"` + root +
		`","relative_folder":"` + id + `","file_identity":"` + id + `","format":"reaper","alternates":["` + id +
		`.rpp"],"availability":"available","scan_id":"s","scanned_at":"2026-12-01T00:00:00Z","file_modified_at":"2026-12-01T00:00:00Z"}]}`
}

func postStar(handler *Handler, homeID, entryID, body string) *httptest.ResponseRecorder {
	request := assistantProgramRequest(http.MethodPost, "/library/star", homeID, body)
	request.SetPathValue("entryID", entryID)
	response := httptest.NewRecorder()
	handler.SetAssistantLibraryStar(response, request)
	return response
}

func TestMusicShortlist_StarsOneCurrentSongForItsOwner(t *testing.T) {
	handler, _, station := musicBaseWithSongs(t)
	list := func(query string) string {
		response := httptest.NewRecorder()
		request := assistantProgramRequest(http.MethodGet, "/library/projects", station.ID, "")
		request.URL.RawQuery = query
		handler.SearchAssistantLibrary(response, request)
		return response.Body.String()
	}
	for range 2 { // A repeated save is the same star.
		if r := postStar(handler, station.ID, "alpha", `{"starred":true}`); r.Code != http.StatusOK || !strings.Contains(r.Body.String(), `"starred":true`) {
			t.Fatalf("star: %d %s", r.Code, r.Body.String())
		}
	}
	if body := list("folder_sections=1&view=shortlist"); !strings.Contains(body, `"shortlist":1`) || !strings.Contains(body, `"id":"alpha"`) || strings.Contains(body, `"id":"gone"`) {
		t.Fatalf("shortlist: %s", body)
	}
	if body := list(""); strings.Contains(body, "star") || strings.Contains(body, "shortlist") {
		t.Fatalf("a read that is not the owner's list told of a star: %s", body)
	}
	if r := postStar(handler, station.ID, "gone", `{"starred":true}`); r.Code != http.StatusConflict || !strings.Contains(r.Body.String(), "not_current") {
		t.Fatalf("unlinked source: %d %s", r.Code, r.Body.String())
	}
	for _, body := range []string{``, `{}`, `{"starred":null}`, `{"starred":"yes"}`, `{"starred":true,"path":"/Music"}`} {
		if r := postStar(handler, station.ID, "alpha", body); r.Code != http.StatusBadRequest {
			t.Errorf("%q: %d", body, r.Code)
		}
	}
	if r := postStar(handler, station.ID, "Alpha", `{"starred":true}`); r.Code != http.StatusConflict {
		t.Errorf("a name was taken for an id: %d", r.Code)
	}
	if r := postStar(handler, station.ID, "alpha", `{"starred":false}`); r.Code != http.StatusOK || !strings.Contains(list("folder_sections=1"), `"shortlist":0`) {
		t.Fatalf("unstar: %d", r.Code)
	}
}

func TestMusicShortlist_RefusesOtherOwnersBasesAndProviders(t *testing.T) {
	handler, _, station := musicBaseWithSongs(t)
	installed, err := handler.installedPluginLister.List()
	if err != nil {
		t.Fatal(err)
	}
	reinstalled := installed[0]
	reinstalled.InstalledAt = time.Now().Add(time.Hour)
	for name, plugins := range map[string][]plugin.InstalledPlugin{"removed": {}, "reinstalled": {reinstalled}} {
		handler.SetInstalledPluginLister(assistantInstalledPluginLister{installed: plugins})
		if r := postStar(handler, station.ID, "alpha", `{"starred":true}`); r.Code != http.StatusConflict {
			t.Errorf("%s provider: %d", name, r.Code)
		}
	}
	handler.SetInstalledPluginLister(assistantInstalledPluginLister{installed: installed})
	handler.currentUserID = func(context.Context) (string, error) { return "elsewhere", nil }
	if r := postStar(handler, station.ID, "alpha", `{"starred":true}`); r.Code != http.StatusNotFound {
		t.Errorf("foreign owner: %d", r.Code)
	}
	other, _, ordinary := songDetailsHome(t)
	if r := postStar(other, ordinary.ID, "alpha", `{"starred":true}`); r.Code != http.StatusNotFound {
		t.Errorf("a Base that is not Music: %d", r.Code)
	}
}
