package sessionhttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestNoteReviewsRequireLiveOrSuccessfulWritingAttempt(t *testing.T) {
	h, cleanup := createTestHandler(t)
	defer cleanup()
	id := createTestWorkspace(t, h, "Kitchen")
	other := createTestWorkspace(t, h, "Other")
	stamp := time.Now().UTC()
	for _, n := range []*session.WorkspaceNote{
		{ID: "list", Name: "List", WorkspaceID: id, Content: strings.Repeat("茶", 285)},
		{ID: "private", Name: "Secret", WorkspaceID: other, Content: "do not show"},
	} {
		n.CreatedAt, n.UpdatedAt = stamp, stamp
		if err := h.store.CreateNote(context.Background(), n); err != nil {
			t.Fatal(err)
		}
	}
	h.SetWorkspaceTaskStore(workspace.NewInMemoryStore())
	live := false
	succeeded := true
	h.SetNoteReviewRuns(func(owner, ticket, run string) bool {
		return live && owner == id && ticket == "one" && run == "current"
	}, func(_ context.Context, owner, ticket, run string) bool {
		return succeeded && owner == id && ticket == "one" && run == "current"
	})
	task := workspace.Task{WorkspaceID: id, ID: "one", CurrentRunID: "current", TicketVersion: 7,
		Status: workspace.TaskStatusInProgress, TicketState: workspace.TicketStateInProgress,
		LinkedNoteIDs: []string{"input", "list", "private", "deleted"},
	}
	for _, noteID := range []string{"list", "private", "deleted", "unlinked"} {
		task.RunNotes = append(task.RunNotes, workspace.RunNoteWrite{RunID: "current", NoteID: noteID, UpdatedAt: stamp})
	}
	get := func() []noteReview {
		t.Helper()
		if err := h.workspaceTaskStore.Save(&workspace.Workspace{ID: id, Tasks: []workspace.Task{task}}); err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest("GET", "/api/workspaces/"+id+"/note-reviews", nil)
		r.SetPathValue("studioID", id)
		w := httptest.NewRecorder()
		h.HandleNoteReviews(w, r)
		var got struct {
			Tickets []noteReview `json:"tickets"`
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil || strings.Contains(w.Body.String(), "Secret") {
			t.Fatal(w.Body.String())
		}
		return got.Tickets
	}
	if rows := get(); len(rows) != 0 {
		t.Fatal("interrupted run still writing")
	}
	live = true
	if rows := get(); len(rows) != 1 || len(rows[0].Legal) != 0 || rows[0].Notes[0].Summary != "" {
		t.Fatalf("active: %+v", rows)
	}
	live = false
	if !task.ApplyRunOutcome(workspace.TicketRunResult{Outcome: workspace.TicketRunSucceeded, RunID: "current"}) {
		t.Fatal("no move to review")
	}
	workspace.RecordTaskExecution(&task, "success", "unrelated model reply", time.Now(), 0)
	rows := get()
	if len(rows) != 1 || rows[0].Version != 7 || len(rows[0].Notes) != 3 || rows[0].Notes[0].Summary != strings.Repeat("茶", 280)+"…" || !rows[0].Notes[1].Unavailable || !rows[0].Notes[2].Unavailable {
		t.Fatalf("review: %+v", rows)
	}
	for _, outcome := range []string{"failed", "cancelled", "blocked"} {
		task.ExecutionHistory[0].Status = outcome
		if len(get()) != 0 {
			t.Fatalf("promoted %s attempt", outcome)
		}
	}
	task.ExecutionHistory[0].Status = "success"
	succeeded = false
	if len(get()) != 0 {
		t.Fatal("cancelled durable run was promoted")
	}
	succeeded = true
	task.RunNotes = task.RunNotes[:1]
	if !h.CanReviewNotes(context.Background(), &task) {
		t.Fatal("missing current decision")
	}
	note, err := h.store.GetNote(context.Background(), "list")
	if err != nil {
		t.Fatal(err)
	}
	note.Content += "edited beyond excerpt"
	note.UpdatedAt = stamp.Add(time.Minute)
	if err := h.store.UpdateNote(context.Background(), note); err != nil {
		t.Fatal(err)
	}
	if !get()[0].Notes[0].Unavailable || h.CanReviewNotes(context.Background(), &task) {
		t.Fatal("offered another writer's note")
	}
	// A decision based on the earlier successful GET cannot accept a note
	// edited, moved or deleted before the versioned transition arrives.
	decide := func() error {
		_, err := workspace.NewTicketService(h.workspaceTaskStore).Transition(id, task.ID, workspace.TicketTransitionInput{
			IfVersion: task.TicketVersion, To: workspace.TicketStateDone, NoteReview: func(current *workspace.Task) bool { return h.CanReviewNotes(t.Context(), current) },
		})
		return err
	}
	if !errors.Is(decide(), workspace.ErrTicketVersionConflict) {
		t.Fatal("accepted another writer's note")
	}
	note.UpdatedAt, note.WorkspaceID = stamp, other
	if err := h.store.UpdateNote(t.Context(), note); err != nil {
		t.Fatal(err)
	}
	if !errors.Is(decide(), workspace.ErrTicketVersionConflict) {
		t.Fatal("accepted moved note")
	}
	if err := h.store.DeleteNote(t.Context(), note.ID); err != nil {
		t.Fatal(err)
	}
	if !errors.Is(decide(), workspace.ErrTicketVersionConflict) {
		t.Fatal("accepted deleted note")
	}
	task.RunNotes[0].RunID = "earlier"
	if len(get()) != 0 {
		t.Fatal("read-only run inherited earlier output")
	}
}

func TestNoteReviewsRejectUnavailableWorkspaces(t *testing.T) {
	h, cleanup := createTestHandler(t)
	defer cleanup()
	h.SetWorkspaceTaskStore(workspace.NewInMemoryStore())
	for _, status := range []workspace.WorkspaceStatus{workspace.StatusTrashed, workspace.StatusMissing} {
		task := workspace.Task{WorkspaceID: "closed", ID: "one", TicketVersion: 3, TicketState: workspace.TicketStateReview}
		if err := h.workspaceTaskStore.Save(&workspace.Workspace{ID: "closed", Status: status, Tasks: []workspace.Task{task}}); err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest("GET", "/api/workspaces/closed/note-reviews", nil)
		r.SetPathValue("studioID", "closed")
		w := httptest.NewRecorder()
		h.HandleNoteReviews(w, r)
		if w.Code != 404 {
			t.Fatalf("%s read: %d", status, w.Code)
		}
		_, err := workspace.NewTicketService(h.workspaceTaskStore).Transition("closed", "one", workspace.TicketTransitionInput{IfVersion: 3, To: workspace.TicketStateDone, NoteReview: func(*workspace.Task) bool { return true }})
		if !errors.Is(err, workspace.ErrTicketVersionConflict) {
			t.Fatalf("%s decision: %v", status, err)
		}
	}
}
