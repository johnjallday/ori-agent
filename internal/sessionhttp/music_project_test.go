package sessionhttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/session"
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

func prepareBlank(t *testing.T, h *Handler, home *workspace.Workspace, copies ...musicItemRef) string {
	t.Helper()
	home, _ = h.workspaceTaskStore.Get(home.ID)
	offer, err := h.projectOptions(t.Context(), musicScope(home), home, "")
	if err != nil {
		t.Fatal(err)
	}
	input, _ := json.Marshal(musicProjectDraft{Version: offer.Version, Name: "New idea", Goal: "Make a demo", Access: "none", Copies: copies})
	w := httptest.NewRecorder()
	h.ReviewMusicProject(w, assistantProgramRequest(http.MethodPost, "/project/review", home.ID, string(input)))
	var response struct{ Token string }
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &response) != nil || response.Token == "" {
		t.Fatalf("review: %d %s", w.Code, w.Body)
	}
	return response.Token
}

func confirmBlank(h *Handler, home, token string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.CommitMusicProject(w, assistantProgramRequest(http.MethodPost, "/project/confirm", home, `{"token":"`+token+`","confirm":true}`))
	return w
}

func TestMusicProjectConcurrentConfirmAndLostReply(t *testing.T) {
	h, store, home := collectedBase(t)
	before, _ := store.List()
	token := prepareBlank(t, h, home)
	results := make(chan *httptest.ResponseRecorder, 6)
	for range 6 {
		go func() { results <- confirmBlank(h, home.ID, token) }()
	}
	var child string
	for range 6 {
		w := <-results
		var answer struct {
			ID string `json:"workspace_id"`
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &answer) != nil || answer.ID == "" || (child != "" && child != answer.ID) {
			t.Fatalf("replay: %d %s", w.Code, w.Body)
		}
		child = answer.ID
	}
	ws, _ := store.Get(child)
	after, _ := store.List()
	if len(after) != len(before)+1 || ws.ParentID != home.ID || ws.Mission != "Make a demo" || ws.GoalFirstRunPending || len(ws.Tasks)+len(ws.AgentInstances)+len(ws.DirectoryReferences) != 0 {
		t.Fatalf("unexpected child %+v", ws)
	}
	if err := store.Update(child, func(ws *workspace.Workspace) error { ws.Mission = "Later"; return nil }); err != nil {
		t.Fatal(err)
	}
	if w := confirmBlank(h, home.ID, token); w.Code != 200 {
		t.Fatal(w.Body)
	}
	ws, _ = store.Get(child)
	if ws.Mission != "Later" {
		t.Fatal("overwrote a later edit")
	}
}

func TestMusicProjectStaleReviewNeverCreates(t *testing.T) {
	h, store, home := collectedBase(t)
	before, _ := store.List()
	_, item, _ := postCollected(t, h, home.ID, map[string]string{"id": uuid.NewString(), "kind": "idea", "title": "Keep"})
	token := prepareBlank(t, h, home, musicItemRef{ID: item.ID, Version: item.Version})
	if err := h.store.DeleteNote(t.Context(), item.ID); err != nil {
		t.Fatal(err)
	}
	if w := confirmBlank(h, home.ID, token); w.Code != 409 {
		t.Fatal(w.Body)
	}
	token = prepareBlank(t, h, home)
	if err := store.Update(home.ID, func(ws *workspace.Workspace) error { ws.Name = "Changed"; return nil }); err != nil {
		t.Fatal(err)
	}
	if w := confirmBlank(h, home.ID, token); w.Code != 409 {
		t.Fatal(w.Body)
	}
	after, _ := store.List()
	if len(before) != len(after) {
		t.Fatal("created on stale review")
	}
}

func TestMusicProjectInterruptedCopiesRetryOnlyThisChild(t *testing.T) {
	h, store, home := collectedBase(t)
	ctx := t.Context()
	var refs []musicItemRef
	for _, title := range []string{"First", "Second"} {
		_, item, _ := postCollected(t, h, home.ID, map[string]string{"id": uuid.NewString(), "kind": "idea", "title": title, "text": "Original"})
		refs = append(refs, musicItemRef{ID: item.ID, Version: item.Version})
	}
	token := prepareBlank(t, h, home, refs...)
	db := h.store.DB()
	var child string
	if err := db.QueryRowContext(ctx, "SELECT child_id FROM music_project_reviews WHERE token=?", token).Scan(&child); err != nil {
		t.Fatal(err)
	}
	// The fixture uses independent memory and SQL stores.
	if err := h.store.CreateWorkspace(ctx, &session.Workspace{ID: child, Name: "New idea"}); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `CREATE TRIGGER fail_second_copy BEFORE INSERT ON workspace_notes WHEN NEW.name='Second'
        BEGIN SELECT RAISE(ABORT,'interrupted'); END`); err != nil {
		t.Fatal(err)
	}
	if w := confirmBlank(h, home.ID, token); w.Code != 503 {
		t.Fatalf("interruption: %d %s", w.Code, w.Body)
	}
	if notes, _ := h.store.ListNotesByWorkspace(ctx, child); len(notes) != 0 {
		t.Fatal("partial copy")
	}
	if _, err := db.ExecContext(ctx, "DROP TRIGGER fail_second_copy"); err != nil {
		t.Fatal(err)
	}
	before, _ := store.List()
	for range 2 {
		if w := confirmBlank(h, home.ID, token); w.Code != 200 {
			t.Fatalf("retry: %d %s", w.Code, w.Body)
		}
	}
	after, _ := store.List()
	notes, err := h.store.ListNotesByWorkspace(ctx, child)
	if err != nil || len(notes) != 2 || len(before) != len(after) {
		t.Fatalf("recovery: %+v %v", notes, err)
	}
	for _, n := range notes {
		if len(n.Tags) != 0 || n.ID == refs[0].ID || n.ID == refs[1].ID {
			t.Fatal("shared original")
		}
	}
	if err := h.store.DeleteNote(ctx, notes[0].ID); err != nil {
		t.Fatal(err)
	}
	if w := confirmBlank(h, home.ID, token); w.Code != 200 {
		t.Fatal(w.Body)
	}
	if items, _ := h.store.ListNotesByWorkspace(ctx, child); len(items) != 1 {
		t.Fatal("restored deleted copy")
	}
	if _, err := h.reviewedMusicItems(ctx, home.ID, refs); err != nil {
		t.Fatal("altered originals")
	}
}

func TestMusicProjectRefusesChangedRuntimeBeforeStaffingOrCopy(t *testing.T) {
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Song"})
	ws.RuntimeState = &workspace.WorkspaceRuntimeState{SelectedModeID: "file_only"}
	if !musicAccessAllowed(ws, true) {
		t.Fatal("file-only refused")
	}
	ws.RuntimeState.SelectedModeID = "ori_assisted"
	if musicAccessAllowed(ws, false) {
		t.Fatal("allowed live mode on retry")
	}
	ws.RuntimeState.SelectedModeID = "file_only"
	ws.RuntimeState.Grants = []workspace.RuntimeCapabilityGrant{{CapabilityKey: "live"}}
	if musicAccessAllowed(ws, true) {
		t.Fatal("allowed additional grant")
	}
	ws.RuntimeState = nil
	ws.AllowNativeMCPCLI = true
	if musicAccessAllowed(ws, true) {
		t.Fatal("allowed native MCP")
	}
}
