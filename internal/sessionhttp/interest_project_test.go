package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacemanager"
)

func interestIdea(t *testing.T, h *Handler, id, title string) musicItemRef {
	t.Helper()
	code, item, _ := postCollected(t, h, id, map[string]string{"id": uuid.NewString(), "kind": "idea", "title": title, "text": "Morning"})
	if code != 200 {
		t.Fatal(code)
	}
	return musicItemRef{ID: item.ID, Version: item.Version}
}

func interestDraft(t *testing.T, h *Handler, id string, copies ...musicItemRef) musicProjectDraft {
	t.Helper()
	w := httptest.NewRecorder()
	h.MusicProjectOptions(w, assistantProgramRequest(http.MethodPost, "/", id, "{}"))
	var view musicProjectOptions
	root, err := h.workspaceStore.GetFolderPath(id)
	if err != nil || w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &view) != nil || view.Version == "" ||
		view.Destination != filepath.Join(root, workspace.SubWorkspacesDir) || view.Folder != "" || view.Assistant != "" {
		t.Fatalf("options: %d %s %v", w.Code, w.Body, err)
	}
	return musicProjectDraft{Version: view.Version, Name: "Island trip", Goal: "Walk the coast", Access: "none", Copies: copies}
}

func interestReview(h *Handler, id string, draft musicProjectDraft) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	input, _ := json.Marshal(draft)
	h.ReviewMusicProject(w, assistantProgramRequest(http.MethodPost, "/", id, string(input)))
	return w
}

func interestToken(t *testing.T, h *Handler, id string, copies ...musicItemRef) (string, string) {
	t.Helper()
	w := interestReview(h, id, interestDraft(t, h, id, copies...))
	var response struct{ Token string }
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &response) != nil || response.Token == "" {
		t.Fatalf("review: %d %s", w.Code, w.Body)
	}
	var child string
	if err := h.store.DB().QueryRowContext(t.Context(), "SELECT child_id FROM music_project_reviews WHERE token=?", response.Token).Scan(&child); err != nil {
		t.Fatal(err)
	}
	if _, err := h.workspaceTaskStore.Get(child); err == nil {
		t.Fatal("review created a workspace")
	}
	return response.Token, child
}

func TestInterestBaseBlankProject(t *testing.T) {
	h, home := newInterestBase(t)
	interestIdea(t, h, home.ID, "Keep at home")
	token, child := interestToken(t, h, home.ID)
	if err := h.workspaceTaskStore.Update(home.ID, func(ws *workspace.Workspace) error {
		ws.Description = "Trip ideas"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if w := confirmBlank(h, home.ID, token); w.Code != 200 || !strings.Contains(w.Body.String(), "/workspaces/island-trip") {
			t.Fatalf("confirm: %d %s", w.Code, w.Body)
		}
	}
	ws, err := h.workspaceTaskStore.Get(child)
	if err != nil || ws.ParentID != home.ID || ws.OwnerUserID != home.OwnerUserID || ws.Mission != "Walk the coast" ||
		ws.GoalFirstRunPending || len(ws.Tasks)+len(ws.AgentInstances)+len(ws.DirectoryReferences) != 0 ||
		h.NeedsManagerSetupForVisit(ws) || h.RequireManager(child) != workspacemanager.ErrManagerRequired {
		t.Fatalf("wrong child: %v, %v", err, ws)
	}
	basePath, _ := h.workspaceStore.GetFolderPath(home.ID)
	path, err := h.workspaceStore.GetFolderPath(child)
	if err != nil || path != filepath.Join(basePath, workspace.SubWorkspacesDir, "island-trip") {
		t.Fatal(path, err)
	}
	if notes, err := h.store.ListNotesByWorkspace(t.Context(), child); err != nil || len(notes) != 0 {
		t.Fatal("unselected material copied")
	}
	if w := interestReview(h, home.ID, interestDraft(t, h, home.ID)); w.Code != 409 || !strings.Contains(w.Body.String(), "already in use") {
		t.Fatalf("duplicate name: %d %s", w.Code, w.Body)
	}
}

func TestInterestBaseRefusesUnreviewedProjectInputs(t *testing.T) {
	h, home := newInterestBase(t)
	op, digest := reviewCreationOperation(t, h, map[string]any{"kind": "group", "interest_base": true, "name": "Writing"})
	w, result := creationOperationRequest(t, h, http.MethodPost, "/"+op+"/confirm", map[string]any{"review_digest": digest})
	if w.Code != http.StatusCreated {
		t.Fatal(w.Body)
	}
	other := result["folder"].(map[string]any)["id"].(string)
	foreign := interestIdea(t, h, other, "Private")
	draft := interestDraft(t, h, home.ID)
	for _, edit := range []func(*musicProjectDraft){
		func(d *musicProjectDraft) { d.Copies = []musicItemRef{foreign} },
		func(d *musicProjectDraft) { d.EntryID = "song" },
		func(d *musicProjectDraft) { d.File = "file.rpp" },
		func(d *musicProjectDraft) { d.Access = "project_folder" },
		func(d *musicProjectDraft) { d.Assistant = "Guide" },
	} {
		d := draft
		edit(&d)
		if w := interestReview(h, home.ID, d); w.Code != 409 {
			t.Fatalf("accepted %+v: %s", d, w.Body)
		}
	}
	token, _ := interestToken(t, h, home.ID)
	if w := confirmBlank(h, other, token); w.Code != 409 {
		t.Fatal("wrong Base accepted")
	}
	h.currentUserID = func(context.Context) (string, error) { return "other", nil }
	if w := confirmBlank(h, home.ID, token); w.Code != 404 {
		t.Fatal("foreign owner accepted")
	}
}

func TestInterestBaseRejectsStaleProjectReview(t *testing.T) {
	for _, change := range []string{"note", "rename", "destination", "access", "collision"} {
		t.Run(change, func(t *testing.T) {
			h, home := newInterestBase(t)
			ref := interestIdea(t, h, home.ID, "Beach")
			token, child := interestToken(t, h, home.ID, ref)
			ctx := t.Context()
			path, _ := h.workspaceStore.GetFolderPath(home.ID)
			dir := filepath.Join(path, workspace.SubWorkspacesDir)
			var err error
			switch change {
			case "note":
				n, _ := h.store.GetNote(ctx, ref.ID)
				n.Content = "Edited"
				err = h.store.UpdateNote(ctx, n)
			case "rename":
				ws, _ := h.store.GetWorkspace(ctx, home.ID)
				err = h.renameWorkspace(ctx, ws, "Outings", "")
			case "destination":
				if err := os.Rename(dir, dir+"-old"); err != nil {
					t.Fatal(err)
				}
				err = os.Symlink(t.TempDir(), dir)
			case "access":
				err = h.workspaceTaskStore.Update(home.ID, func(ws *workspace.Workspace) error { ws.AllowNativeMCPCLI = true; return nil })
			case "collision":
				err = os.Mkdir(filepath.Join(dir, "island-trip"), 0750)
			}
			if err != nil {
				t.Fatal(err)
			}
			if w := confirmBlank(h, home.ID, token); w.Code != 409 {
				t.Fatalf("stale review: %d %s", w.Code, w.Body)
			}
			if _, err := h.workspaceTaskStore.Get(child); err == nil {
				t.Fatal("created a child")
			}
		})
	}
}

func TestInterestBaseInterruptedCopies(t *testing.T) {
	for _, changeAccess := range []bool{false, true} {
		h, home := newInterestBase(t)
		one, two := interestIdea(t, h, home.ID, "First"), interestIdea(t, h, home.ID, "Second")
		interestIdea(t, h, home.ID, "Unselected")
		token, child := interestToken(t, h, home.ID, one, two)
		ctx, db := t.Context(), h.store.DB()
		if _, err := db.ExecContext(ctx, `CREATE TRIGGER fail_copy BEFORE INSERT ON workspace_notes WHEN NEW.name='Second'
			BEGIN SELECT RAISE(ABORT,'interrupted'); END`); err != nil {
			t.Fatal(err)
		}
		if w := confirmBlank(h, home.ID, token); w.Code != 503 {
			t.Fatalf("interrupted: %d %s", w.Code, w.Body)
		}
		if _, err := db.ExecContext(ctx, "DROP TRIGGER fail_copy"); err != nil {
			t.Fatal(err)
		}
		if notes, err := h.store.ListNotesByWorkspace(ctx, child); err != nil || len(notes) != 0 {
			t.Fatal("partial copy")
		}
		if changeAccess {
			if err := h.workspaceTaskStore.Update(child, func(ws *workspace.Workspace) error { ws.AllowNativeMCPCLI = true; return nil }); err != nil {
				t.Fatal(err)
			}
			if w := confirmBlank(h, home.ID, token); w.Code != 409 {
				t.Fatal("granted workspace accepted")
			}
			if notes, err := h.store.ListNotesByWorkspace(ctx, child); err != nil || len(notes) != 0 {
				t.Fatal("copied after access changed")
			}
			continue
		}
		for range 2 {
			if w := confirmBlank(h, home.ID, token); w.Code != 200 {
				t.Fatalf("retry: %d %s", w.Code, w.Body)
			}
		}
		notes, err := h.store.ListNotesByWorkspace(ctx, child)
		if err != nil || len(notes) != 2 || notes[0].Name == notes[1].Name {
			t.Fatal("wrong number of copies", err)
		}
		for _, n := range notes {
			if n.ID == one.ID || n.ID == two.ID || n.Name == "Unselected" || len(n.Tags) != 0 {
				t.Fatal("wrong copy", n)
			}
		}
		copyNote, err := h.store.GetNote(ctx, notes[0].ID)
		if err != nil {
			t.Fatal(err)
		}
		copyNote.Content = "Later"
		if err := h.store.UpdateNote(ctx, copyNote); err != nil {
			t.Fatal(err)
		}
		if _, err := h.reviewedMusicItems(ctx, home.ID, []musicItemRef{one, two}); err != nil {
			t.Fatal("originals changed")
		}
		if ids, err := h.workspaceTaskStore.List(); err != nil || len(ids) != 2 {
			t.Fatal("duplicate child", ids)
		}
	}
}
