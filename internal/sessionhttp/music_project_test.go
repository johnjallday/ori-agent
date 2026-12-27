package sessionhttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestMusicProjectScratchReviewNeedsNoLibraryManagerModelOrGrant(t *testing.T) {
	h, store, home := collectedBase(t)
	scope := musicScope(home)
	if err := store.Update(home.ID, func(ws *workspace.Workspace) error {
		state := ws.GetAssistantProgramState()
		state.ProjectLibrary = nil
		ws.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	before, _ := store.List()
	w := httptest.NewRecorder()
	h.MusicProjectOptions(w, assistantProgramRequest(http.MethodPost, "/project/options", home.ID, `{"entry_id":""}`))
	var view musicProjectOptions
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &view) != nil || view.Base != home.Name || view.Version == "" ||
		view.Assistant != "" || view.Folder != "" || len(view.Files) != 0 {
		t.Fatalf("scratch review: %d %s", w.Code, w.Body)
	}
	after, _ := store.List()
	if len(before) != len(after) {
		t.Fatal("review created a workspace")
	}
	home, _ = store.Get(home.ID)
	offer, err := h.projectOptions(t.Context(), scope, home, "")
	if err != nil {
		t.Fatal(err)
	}
	draft := musicProjectDraft{Version: view.Version, Name: "New idea", Access: "none"}
	if !draft.matches(offer) {
		t.Fatal("scratch refused")
	}
	draft.Access = "project_folder"
	if draft.matches(offer) {
		t.Fatal("scratch granted a folder")
	}
	draft.Access = "none"
	draft.Assistant = "Guide"
	if draft.matches(offer) {
		t.Fatal("inherited manager")
	}
}

func TestMusicProjectNeedsExactOfferedFileAccessAndAssistant(t *testing.T) {
	o := projectOffer{musicProjectOptions: musicProjectOptions{Version: "now", Folder: "/demo", Files: []string{"take.rpp", "early.rpp"}, Assistant: "Sam"}}
	d := musicProjectDraft{Name: "Bridge", Version: "now", EntryID: "one", Access: "project_folder", File: "early.rpp", Assistant: "Sam"}
	if !d.matches(o) {
		t.Fatal("offered choice refused")
	}
	for _, change := range []func(*musicProjectDraft){
		func(d *musicProjectDraft) { d.Access = "read_only" }, func(d *musicProjectDraft) { d.Access = "file_only" },
		func(d *musicProjectDraft) { d.File = "" }, func(d *musicProjectDraft) { d.File = "../take.rpp" },
		func(d *musicProjectDraft) { d.Assistant = "Base team" }, func(d *musicProjectDraft) { d.Version = "old" },
	} {
		other := d
		change(&other)
		if other.matches(o) {
			t.Fatalf("accepted %+v", other)
		}
	}
}

func TestMusicProjectChecksExactSelectedItemVersions(t *testing.T) {
	h, _, home := collectedBase(t)
	_, item, _ := postCollected(t, h, home.ID, map[string]string{"id": uuid.NewString(), "kind": "idea", "title": "Bridge", "text": "first cut"})
	ref := musicItemRef{ID: item.ID, Version: item.Version}
	notes, err := h.reviewedMusicItems(t.Context(), home.ID, []musicItemRef{ref})
	if err != nil || len(notes) != 1 {
		t.Fatal(err)
	}
	if _, err := h.reviewedMusicItems(t.Context(), "elsewhere", []musicItemRef{ref}); err == nil {
		t.Fatal("copied foreign note")
	}
	if _, err := h.reviewedMusicItems(t.Context(), home.ID, []musicItemRef{ref, ref}); err == nil {
		t.Fatal("twice")
	}
	notes[0].Content = "different"
	if err := h.store.UpdateNote(t.Context(), notes[0]); err != nil {
		t.Fatal(err)
	}
	if _, err := h.reviewedMusicItems(t.Context(), home.ID, []musicItemRef{ref}); err == nil {
		t.Fatal("accepted edited note")
	}
}
