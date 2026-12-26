package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func collectedBase(t *testing.T) (*Handler, *workspace.InMemoryStore, *workspace.Workspace) {
	t.Helper()
	handler, store, station := musicBaseWithSongs(t)
	keepNotesOf(t, handler, station)
	return handler, store, station
}

// keepNotesOf gives the note store the workspace row its notes belong to.
func keepNotesOf(t *testing.T, handler *Handler, station *workspace.Workspace) {
	t.Helper()
	if err := handler.store.CreateWorkspace(t.Context(), &session.Workspace{ID: station.ID, Name: station.Name}); err != nil {
		t.Fatal(err)
	}
}

func postCollected(t *testing.T, handler *Handler, homeID string, body map[string]string) (int, collectedItem, string) {
	t.Helper()
	encoded, _ := json.Marshal(body)
	response := httptest.NewRecorder()
	handler.SaveMusicCollected(response, assistantProgramRequest(http.MethodPost, "/collected", homeID, string(encoded)))
	return decodeCollected(t, response)
}

func postCollectedSong(t *testing.T, handler *Handler, homeID, noteID, body string) (int, collectedItem, string) {
	t.Helper()
	request := assistantProgramRequest(http.MethodPost, "/collected/song", homeID, body)
	request.SetPathValue("noteID", noteID)
	response := httptest.NewRecorder()
	handler.SetMusicCollectedSong(response, request)
	return decodeCollected(t, response)
}

func decodeCollected(t *testing.T, response *httptest.ResponseRecorder) (int, collectedItem, string) {
	t.Helper()
	var answer struct {
		Item   collectedItem `json:"item"`
		Reason string        `json:"reason"`
	}
	_ = json.Unmarshal(response.Body.Bytes(), &answer)
	return response.Code, answer.Item, answer.Reason
}

func listCollected(t *testing.T, handler *Handler, homeID, query string) collectedView {
	t.Helper()
	request := assistantProgramRequest(http.MethodGet, "/collected", homeID, "")
	request.URL.RawQuery = query
	response := httptest.NewRecorder()
	handler.ListMusicCollected(response, request)
	var answer struct {
		Collected collectedView `json:"collected"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil || response.Code != http.StatusOK {
		t.Fatalf("list: %d %s", response.Code, response.Body.String())
	}
	return answer.Collected
}

func TestMusicCollected_SavesAnIdeaAndAReferenceAsBaseNotes(t *testing.T) {
	handler, _, station := collectedBase(t)
	idea := map[string]string{"id": uuid.NewString(), "kind": "idea", "title": "Blue hour", "text": "Scratch vocal", "entry_id": "alpha"}
	for range 2 { // An answer that was lost, then the same press again.
		code, item, _ := postCollected(t, handler, station.ID, idea)
		if code != http.StatusOK || item.ID != idea["id"] || item.Song == nil || item.Song.EntryID != "alpha" {
			t.Fatalf("idea: %d %+v", code, item)
		}
	}
	changed := map[string]string{"id": idea["id"], "kind": "idea", "title": "Blue hour", "text": "Other words"}
	if code, _, reason := postCollected(t, handler, station.ID, changed); code != http.StatusConflict || reason != "already_saved" {
		t.Fatalf("different words passed as saved: %d %s", code, reason)
	}
	link := map[string]string{"id": uuid.NewString(), "kind": "reference", "title": "Drum sound", "text": "Second verse\n<b>loud</b>", "address": "https://example.com/a?b=c"}
	code, item, _ := postCollected(t, handler, station.ID, link)
	if code != http.StatusOK || item.Address != link["address"] || item.Host != "example.com" || item.Text != link["text"] || item.Song != nil {
		t.Fatalf("reference: %d %+v", code, item)
	}
	for _, id := range []string{idea["id"], link["id"]} {
		if note, err := handler.store.GetNote(t.Context(), id); err != nil || !slices.Contains(note.Tags, workspace.NoteTagOwnerOnly) {
			t.Fatalf("agents would be told of it: %+v %v", note, err)
		}
	}
	view := listCollected(t, handler, station.ID, "")
	if view.Total != 2 || len(view.Items) != 2 {
		t.Fatalf("list: %+v", view)
	}
	// An idea from before this list, and a note that is neither.
	for _, note := range []*session.WorkspaceNote{
		{ID: "old", WorkspaceID: station.ID, Name: "Old idea", Content: "Hum", Tags: []string{"song-idea"}},
		{ID: "plain", WorkspaceID: station.ID, Name: "Plan", Content: "x"},
	} {
		if err := handler.store.CreateNote(t.Context(), note); err != nil {
			t.Fatal(err)
		}
	}
	if code, item, _ := postCollectedSong(t, handler, station.ID, "old", `{"entry_id":"alpha"}`); code != http.StatusOK || item.Song == nil {
		t.Fatalf("an older idea was not related: %d %+v", code, item)
	}
	if view := listCollected(t, handler, station.ID, "offset=2"); view.Total != 3 || len(view.Items) != 1 {
		t.Fatalf("second page: %+v", view)
	}
	if doc, err := handler.assistantLibraryStore().Read(musicScope(station)); err != nil || len(doc.NoteSongs) != 2 {
		t.Fatalf("relations: %+v %v", doc.NoteSongs, err)
	} else {
		for _, entry := range doc.Entries {
			if entry.StarredAt != nil {
				t.Error("relating a song starred it")
			}
		}
	}
}

func TestMusicCollected_RefusesWhatItCannotKeep(t *testing.T) {
	handler, _, station := collectedBase(t)
	for name, change := range map[string]map[string]string{
		"title":       {"title": " "},
		"title ":      {"title": "a\nb"},
		"text":        {"text": strings.Repeat("a", maxCollectedText+1)},
		"address":     {"kind": "reference", "address": "http://127.0.0.1/admin"},
		"address ":    {"kind": "reference", "address": "javascript:alert(1)"},
		"address  ":   {"kind": "reference", "address": "https://example.com/?access_token=abcdef0123456789"},
		"address   ":  {"kind": "reference"},
		"invalid":     {"kind": "idea", "address": "https://example.com/"},
		"invalid ":    {"kind": "plan"},
		"invalid  ":   {"id": "../../note"},
		"not_current": {"entry_id": "gone"},
	} {
		body := map[string]string{"id": uuid.NewString(), "kind": "idea", "title": "Night"}
		for key, value := range change {
			body[key] = value
		}
		if code, _, reason := postCollected(t, handler, station.ID, body); code < 400 || reason != strings.TrimSpace(name) {
			t.Errorf("%q: %d %q", name, code, reason)
		}
	}
	// Another workspace's note ID is never answered for or related.
	if err := handler.store.CreateWorkspace(t.Context(), &session.Workspace{ID: "other", Name: "Other"}); err != nil {
		t.Fatal(err)
	}
	foreign := uuid.NewString()
	if err := handler.store.CreateNote(t.Context(), &session.WorkspaceNote{ID: foreign, WorkspaceID: "other", Name: "Private", Tags: []string{"song-idea"}}); err != nil {
		t.Fatal(err)
	}
	if code, item, _ := postCollected(t, handler, station.ID, map[string]string{"id": foreign, "kind": "idea", "title": "Night"}); code != http.StatusConflict || item.Title != "" {
		t.Errorf("foreign note: %d %+v", code, item)
	}
	if code, _, _ := postCollectedSong(t, handler, station.ID, foreign, `{"entry_id":"alpha"}`); code != http.StatusNotFound {
		t.Errorf("foreign note related: %d", code)
	}
	if view := listCollected(t, handler, station.ID, ""); view.Total != 0 {
		t.Fatalf("something was saved: %+v", view)
	}
}

func TestMusicCollected_StaysReadableWhenItsSongOrAddressIsNot(t *testing.T) {
	handler, store, station := collectedBase(t)
	id := uuid.NewString()
	if code, _, reason := postCollected(t, handler, station.ID, map[string]string{"id": id, "kind": "reference", "title": "Drums", "address": "https://example.com/", "text": "Loud", "entry_id": "alpha"}); code != http.StatusOK {
		t.Fatal(code, reason)
	}
	if err := store.Update(station.ID, func(ws *workspace.Workspace) error {
		state := ws.GetAssistantProgramState()
		state.ProjectLibrary = []byte(strings.Replace(string(state.ProjectLibrary), `"approved_at":"2026-12-01T00:00:00Z"}`,
			`"approved_at":"2026-12-01T00:00:00Z","revoked_at":"2026-12-03T00:00:00Z"}`, 1))
		ws.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	item := listCollected(t, handler, station.ID, "").Items[0]
	if item.Song == nil || item.Song.EntryID != "" || item.Song.Name != "alpha" || item.Text != "Loud" {
		t.Fatalf("unlinked song: %+v", item)
	}
	// Edited in the notes page to an address Ori does not keep.
	note, err := handler.store.GetNote(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	note.Content = "javascript:alert(1)\n\nLoud"
	if err := handler.store.UpdateNote(t.Context(), note); err != nil {
		t.Fatal(err)
	}
	if item := listCollected(t, handler, station.ID, "").Items[0]; item.Address != "" || item.Host != "" || item.Text != note.Content {
		t.Fatalf("unsafe address: %+v", item)
	}
}

func TestMusicCollected_IsTheOwnersMusicBaseAlone(t *testing.T) {
	handler, _, station := collectedBase(t)
	body := map[string]string{"id": uuid.NewString(), "kind": "idea", "title": "Night"}
	installed, err := handler.installedPluginLister.List()
	if err != nil {
		t.Fatal(err)
	}
	handler.SetInstalledPluginLister(assistantInstalledPluginLister{})
	if code, _, reason := postCollected(t, handler, station.ID, body); code != http.StatusConflict || reason != "read_only" {
		t.Errorf("provider gone: %d %s", code, reason)
	}
	if view := listCollected(t, handler, station.ID, ""); view.Total != 0 {
		t.Errorf("read-only Base: %+v", view)
	}
	handler.SetInstalledPluginLister(assistantInstalledPluginLister{installed: installed})
	handler.currentUserID = func(context.Context) (string, error) { return "elsewhere", nil }
	if code, _, _ := postCollected(t, handler, station.ID, body); code != http.StatusNotFound {
		t.Errorf("foreign owner: %d", code)
	}
	other, _, ordinary := songDetailsHome(t)
	keepNotesOf(t, other, ordinary)
	if code, _, _ := postCollected(t, other, ordinary.ID, body); code != http.StatusNotFound {
		t.Errorf("a Base that is not Music: %d", code)
	}
}
