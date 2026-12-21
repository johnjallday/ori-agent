package sessionhttp

import (
	"context"
	"encoding/json"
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
	for _, n := range []*session.WorkspaceNote{
		{ID: "list", Name: "List", WorkspaceID: id, Content: strings.Repeat("茶", 285)},
		{ID: "private", Name: "Secret", WorkspaceID: other, Content: "do not show"},
	} {
		n.CreatedAt, n.UpdatedAt = time.Now(), time.Now()
		if err := h.store.CreateNote(context.Background(), n); err != nil {
			t.Fatal(err)
		}
	}
	h.SetWorkspaceTaskStore(workspace.NewInMemoryStore())
	live := false
	h.SetTicketRunActive(func(owner, ticket, run string) bool {
		return live && owner == id && ticket == "one" && run == "current"
	})
	task := workspace.Task{WorkspaceID: id, ID: "one", CurrentRunID: "current", TicketVersion: 7,
		Status: workspace.TaskStatusInProgress, TicketState: workspace.TicketStateInProgress,
		LinkedNoteIDs: []string{"input", "list", "private", "deleted"},
		RunNotes:      &workspace.RunNoteWrites{RunID: "current", NoteIDs: []string{"list", "private", "deleted", "unlinked"}},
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
	task.RunNotes.RunID = "earlier"
	if len(get()) != 0 {
		t.Fatal("read-only run inherited earlier output")
	}
}
