package sessionhttp

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func returningList(t *testing.T) (*reviewFixture, restoreNoteRequest) {
	f := newReviewFixture(t)
	f.begin("a", "first")
	id := f.save("a", "first", "", "List", "# Pantry\n2 lemons\n[[Recipes]]")
	f.finish("a")
	if err := f.decide(f.reviews()[0], workspace.TicketStateDone); err != nil {
		t.Fatal(err)
	}
	f.begin("b", "next")
	f.save("b", "next", id, "Market list", "# Market\n4 lemons")
	f.save("b", "next", "", "Recipes", "Make lemonade")
	f.finish("b")
	row := f.reviews()[0]
	return f, restoreNoteRequest{TicketID: row.ID, Version: row.Version, RunID: row.RunID, NoteID: id}
}

func (f *reviewFixture) postRestore(id string, req any) int {
	body, _ := json.Marshal(req)
	r := httptest.NewRequest("POST", "/", bytes.NewReader(body))
	r.SetPathValue("studioID", id)
	w := httptest.NewRecorder()
	f.RestoreNoteReview(w, r)
	return w.Code
}

func (f *reviewFixture) note(id string) *session.WorkspaceNote {
	f.t.Helper()
	n, err := f.store.GetNote(f.t.Context(), id)
	if err != nil {
		f.t.Fatal(err)
	}
	return n
}

func (f *reviewFixture) file(name, id string) string {
	dir, err := f.workspaceStore.GetFolderPath(f.id)
	if err != nil {
		f.t.Fatal(err)
	}
	return filepath.Join(dir, workspace.NotesDir, workspace.NoteFilename(name, id))
}

func TestRestoreReviewOnceLeavesSiblingAndDecisionIntact(t *testing.T) {
	f, req := returningList(t)
	before := f.reviews()[0]
	original := f.note(req.NoteID)
	codes := make(chan int, 2)
	for range 2 {
		go func() { codes <- f.postRestore(f.id, req) }()
	}
	got := []int{<-codes, <-codes}
	slices.Sort(got)
	if !slices.Equal(got, []int{204, 409}) {
		t.Fatal(got)
	}
	n := f.note(req.NoteID)
	if n.Name != "List" || n.Content != "# Pantry\n2 lemons\n[[Recipes]]" || !n.CreatedAt.Equal(original.CreatedAt) || !n.UpdatedAt.After(original.UpdatedAt) {
		t.Fatalf("restored %+v", n)
	}
	oldPath := f.file("Market list", req.NoteID)
	if _, err := os.Stat(oldPath); !os.IsNotExist(err) {
		t.Fatal("left renamed file")
	}
	if synced, err := f.syncImportedNoteIfChanged(t.Context(), n, original, oldPath); err != nil || synced {
		t.Fatal("re-imported a stale scan after a rename", err)
	}
	data, err := os.ReadFile(f.file(n.Name, n.ID))
	if err != nil || !strings.Contains(string(data), n.Content) {
		t.Fatal(string(data), err)
	}
	if count, err := f.importWorkspaceNoteFilesForWorkspace(t.Context(), f.id); err != nil || count != 0 {
		t.Fatal("unexpected reimport", count, err)
	}
	after := f.reviews()[0]
	if !after.Notes[0].Restored || len(after.Notes[0].Changes) != 0 || after.Notes[1].Summary != "Make lemonade" || after.Version != before.Version || len(after.Legal) == 0 {
		t.Fatalf("review %+v", after)
	}
	if err := f.decide(before, workspace.TicketStateDone); !errors.Is(err, workspace.ErrTicketVersionConflict) {
		t.Fatal("stale decision", err)
	}
	if err := f.decide(after, workspace.TicketStateDone); err != nil || len(f.reviews()) != 0 {
		t.Fatal("fresh decision", err)
	}
	if f.postRestore(f.id, req) != 409 || !f.note(n.ID).UpdatedAt.Equal(n.UpdatedAt) {
		t.Fatal("restored twice")
	}
	var links int
	if err := f.store.DB().QueryRowContext(t.Context(), `SELECT count(*) FROM note_links WHERE source_note_id=? AND target_note_id=?`, n.ID, after.Notes[1].ID).Scan(&links); err != nil || links != 1 {
		t.Fatal("missing link", err)
	}
}

func TestRestoreReviewRefusesStaleOrUntrustedRequest(t *testing.T) {
	f, req := returningList(t)
	original := f.note(req.NoteID)
	if f.postRestore(f.id, map[string]any{"ticket_id": req.TicketID, "version": req.Version, "run_id": req.RunID, "note_id": req.NoteID, "content": "injected"}) != 400 {
		t.Fatal("accepted browser text")
	}
	if f.postRestore("another", req) != 409 {
		t.Fatal("wrong workspace")
	}
	for _, change := range []func(*restoreNoteRequest){func(r *restoreNoteRequest) { r.Version-- }, func(r *restoreNoteRequest) { r.Version = 0 }, func(r *restoreNoteRequest) { r.RunID = "first" }, func(r *restoreNoteRequest) { r.TicketID = "a" }, func(r *restoreNoteRequest) { r.NoteID = f.reviews()[0].Notes[1].ID }} {
		bad := req
		change(&bad)
		if got := f.postRestore(f.id, bad); got == 204 {
			t.Fatalf("accepted %+v", bad)
		}
	}
	if !f.note(req.NoteID).UpdatedAt.Equal(original.UpdatedAt) {
		t.Fatal("refusal changed note")
	}
	original.Content = "manual edit with same timestamp"
	if err := f.store.UpdateNote(t.Context(), original); err != nil {
		t.Fatal(err)
	}
	if f.postRestore(f.id, req) != 409 || f.note(original.ID).Content != original.Content || !f.reviews()[0].Notes[0].Unavailable {
		t.Fatal("overwrote edit")
	}
}

func TestRestoreReviewRechecksLiveOutput(t *testing.T) {
	for _, scenario := range []string{"failed", "unlinked", "missing copy", "moved", "deleted", "superseded", "trashed", "later run", "cancelled in database", "folder unavailable", "folder rebound"} {
		t.Run(scenario, func(t *testing.T) {
			f, req := returningList(t)
			n := f.note(req.NoteID)
			var err error
			switch scenario {
			case "folder unavailable":
				f.SetWorkspaceStore(nil)
			case "folder rebound":
				dir, _ := f.workspaceStore.GetFolderPath(f.id)
				err = os.WriteFile(filepath.Join(dir, workspace.WorkspaceConfigFile), []byte(`{"id":"different"}`), 0600)
			case "cancelled in database":
				_, err = f.store.DB().ExecContext(t.Context(), `UPDATE workspace_runs SET status='cancelled' WHERE id=?`, req.RunID)
			case "failed":
				f.SetNoteReviewRuns(nil, nil)
			case "unlinked":
				_, err = workspace.NewTicketService(f.workspaceTaskStore).UnlinkNote(t.Context(), f.id, req.TicketID, n.ID, req.Version)
				req.Version = f.reviews()[0].Version
			case "missing copy":
				_, err = f.store.DB().ExecContext(t.Context(), `DELETE FROM note_review_copies WHERE note_id=?`, n.ID)
			case "moved":
				n.WorkspaceID = createTestWorkspace(t, f.Handler, "Other")
				err = f.store.UpdateNote(t.Context(), n)
			case "deleted":
				err = f.store.DeleteNote(t.Context(), n.ID)
			case "superseded":
				f.begin("c", "failed")
				f.save("c", "failed", n.ID, "edited", "5 lemons")
				f.finish("c")
				n = f.note(n.ID)
				if rows := f.reviews(); len(rows) != 1 || !rows[0].Notes[0].Unavailable {
					t.Fatal("exposed failed attempt")
				}
			case "trashed":
				err = f.workspaceTaskStore.Update(f.id, func(ws *workspace.Workspace) error { ws.Status = workspace.StatusTrashed; return nil })
			case "later run":
				f.begin("b", "later")
			}
			if err != nil {
				t.Fatal(err)
			}
			if f.postRestore(f.id, req) != 409 {
				t.Fatal("accepted stale action")
			}
			if scenario == "deleted" {
				if _, err = f.store.GetNote(t.Context(), n.ID); !errors.Is(err, session.ErrNoteNotFound) {
					t.Fatal("resurrected")
				}
			} else if !f.note(n.ID).UpdatedAt.Equal(n.UpdatedAt) {
				t.Fatal("changed note")
			}
		})
	}
}

func TestRestoreReviewRestartPublishesOnlyCommittedMirror(t *testing.T) {
	for _, committed := range []bool{false, true} {
		f, req := returningList(t)
		prefix := ".tmp-previous-"
		if committed {
			if f.postRestore(f.id, req) != 204 {
				t.Fatal("restore failed")
			}
			prefix = ".tmp-note-"
		}
		// Simulate process exit on either side of COMMIT, with no visible file.
		token := uuid.NewString()
		n := f.note(req.NoteID)
		path := f.file(n.Name, n.ID)
		if err := os.Rename(path, filepath.Join(filepath.Dir(path), prefix+token)); err != nil {
			t.Fatal(err)
		}
		if _, err := f.store.DB().ExecContext(t.Context(), `UPDATE note_review_copies SET mirror_pending=? WHERE note_id=?`, token, n.ID); err != nil {
			t.Fatal(err)
		}
		for range 2 {
			if err := session.NewSQLiteStore(f.store.DB()).RecoverNoteReviews(t.Context(), f.workspaceStore); err != nil {
				t.Fatal(err)
			}
		}
		if data, err := os.ReadFile(path); err != nil || !strings.Contains(string(data), n.Content) {
			t.Fatal("missing committed mirror", err)
		}
		if row := f.reviews()[0]; row.Notes[0].Restored != committed || len(row.Legal) == 0 {
			t.Fatal("blocked sibling after restart")
		}
	}
}

func TestRestoreReviewRollsBackOnUnsafeMirror(t *testing.T) {
	for _, name := range []string{"Market list", "List"} {
		t.Run(name, func(t *testing.T) {
			f, req := returningList(t)
			path := f.file(name, req.NoteID)
			before := f.note(req.NoteID)
			if err := os.WriteFile(path, []byte("external edit"), 0600); err != nil {
				t.Fatal(err)
			}
			if f.postRestore(f.id, req) != 409 {
				t.Fatal("overwrote mirror")
			}
			if got, err := os.ReadFile(path); err != nil || string(got) != "external edit" {
				t.Fatal("lost external edit")
			}
			if !f.note(req.NoteID).UpdatedAt.Equal(before.UpdatedAt) || len(f.reviews()[0].Notes[0].Changes) == 0 {
				t.Fatal("consumed on failure")
			}
		})
	}
}

func TestRestoreReviewPreservesTagsAndReindexesHeadings(t *testing.T) {
	f := newReviewFixture(t)
	n := &session.WorkspaceNote{ID: "tagged", WorkspaceID: f.id, Name: "List", Content: "Draft", Tags: []string{"groceries", "apple"}, CreatedAt: time.Now(), UpdatedAt: time.Now()}
	if err := f.store.CreateNote(t.Context(), n); err != nil {
		t.Fatal(err)
	}
	f.begin("one", "first")
	f.save("one", "first", n.ID, n.Name, "# Pantry")
	f.finish("one")
	if err := f.decide(f.reviews()[0], workspace.TicketStateDone); err != nil {
		t.Fatal(err)
	}
	f.begin("two", "new")
	f.save("two", "new", n.ID, n.Name, "# Market")
	f.finish("two")
	row := f.reviews()[0]
	if f.postRestore(f.id, restoreNoteRequest{TicketID: row.ID, RunID: row.RunID, Version: row.Version, NoteID: n.ID}) != 204 {
		t.Fatal("not restored")
	}
	if tags := f.note(n.ID).Tags; !slices.Contains(tags, "apple") || !slices.Contains(tags, "groceries") {
		t.Fatal(tags)
	}
	var heading string
	if err := f.store.DB().QueryRowContext(t.Context(), `SELECT text FROM note_headings WHERE note_id=?`, n.ID).Scan(&heading); err != nil || heading != "Pantry" {
		t.Fatal(heading, err)
	}
	if err := f.decide(f.reviews()[0], workspace.TicketStateInProgress); err != nil {
		t.Fatal(err)
	}
}
