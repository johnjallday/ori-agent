package server

import (
	"encoding/json"
	"fmt"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func (f *firstLookFixture) offer(t *testing.T) string {
	t.Helper()
	status, view := f.look("POST", "/open", "")
	if status != 200 || view["state"] != "offered" {
		t.Fatal(status, view)
	}
	return view["revision"].(string)
}

func choice(rev, action string, selected ...string) string {
	data, _ := json.Marshal(map[string]any{"revision": rev, "action": action, "selected": selected})
	return string(data)
}

func TestProjectNotesOnlyReviewedSelection(t *testing.T) {
	f := newFirstLook(t)
	rev := f.offer(t)
	for _, bad := range []string{choice(rev, "start"), choice(rev, "start", "Other"), choice(rev, "start", "Recipes", "Recipes"), choice("old", "start", "Recipes"), choice(rev, "later", "Recipes"), fmt.Sprintf(`{"revision":%q,"action":"start","selected":["Recipes"],"manager":"Other"}`, rev)} {
		if status, body := f.look("POST", "/decide", bad); status != 409 {
			t.Fatal(status, body)
		}
	}
	f.pin = "different"
	if status, body := f.look("POST", "/decide", choice(rev, "start", "Recipes")); status != 409 {
		t.Fatal(status, body)
	}
	f.pin = "test-pin"
	if status, body := f.look("POST", "/decide", choice(rev, "later")); status != 200 || body["state"] != "later" {
		t.Fatal(status, body)
	}
	for _, path := range []string{"/open", "/decide"} {
		if _, body := f.look("POST", path, choice(rev, "start", "Recipes")); body["state"] != "later" || body["notes"] != nil {
			t.Fatal(body)
		}
	}
	f.checkQuiet(t)
	if f.calls.Load() != 1 {
		t.Fatal(f.calls.Load())
	}
}

func TestProjectNotesDoublePressAndRefusal(t *testing.T) {
	f := newFirstLook(t)
	rev := f.offer(t)
	var starts atomic.Int32
	f.builder.sessionHandler.SetProjectNoteStarter(func(id string, ticket *workspace.Ticket) bool {
		if id != f.id || ticket.Assignee != "Duck Dinner Manager" || !slices.Equal(ticket.LinkedNoteIDs, []string{f.note}) {
			t.Error("wrong target", id, ticket)
		}
		return starts.Add(1) == 1
	})
	decision := choice(rev, "start", "Recipes", "Shopping list")
	goNow := make(chan struct{})
	replies := make(chan int, 2)
	for range 2 {
		go func() { <-goNow; status, _ := f.look("POST", "/decide", decision); replies <- status }()
	}
	close(goNow)
	for range 2 {
		if status := <-replies; status != 200 {
			t.Fatal(status)
		}
	}
	for _, path := range []string{"/decide", "/open"} {
		_, view := f.look("POST", path, decision)
		work := view["work"].([]any)
		if len(work) != 2 || work[0].(map[string]any)["state"] != "starting" || work[1].(map[string]any)["state"] != "refused" {
			t.Fatal(view)
		}
	}
	ws, err := f.builder.workspaceStore.Get(f.id)
	if err != nil || len(ws.Tasks) != 2 || starts.Load() != 2 || f.calls.Load() != 1 {
		t.Fatal(err, starts.Load(), f.calls.Load())
	}
	for i := range ws.Tasks {
		task := &ws.Tasks[i]
		if !task.AwaitingExecutionIntent || task.CurrentRunID != "" || len(task.NoteOutputs()) != 0 || workspace.FirstTaskRecipe(task) != workspace.ProjectNoteRecipe {
			t.Fatal("acknowledgement was not work", task)
		}
	}
}

func TestProjectNotesManualTicketRun(t *testing.T) {
	f := newFirstLook(t)
	rev := f.offer(t)
	f.send = func(_, payload string) (string, error) {
		var data map[string]string
		if json.Unmarshal([]byte(payload), &data) != nil || data["selected_note"] != "Shopping list" || data["project_description"] != projectPrompt {
			t.Error("wrong note input", payload)
		}
		return "- Duck\n- Cherries", nil
	}
	decision := choice(rev, "start", "Shopping list")
	for range 2 {
		if status, body := f.look("POST", "/decide", decision); status != 200 {
			t.Fatal(status, body)
		}
	}
	deadline := time.Now().Add(8 * time.Second)
	for {
		ws, err := f.builder.workspaceStore.Get(f.id)
		if err != nil || len(ws.Tasks) != 1 {
			t.Fatal(err, len(ws.Tasks))
		}
		task := ws.Tasks[0]
		if task.Status == workspace.TaskStatusCompleted {
			if task.CurrentRunID == "" || task.CanonicalState() != workspace.TicketStateReview || len(task.NoteOutputs()) != 1 || task.To != "Duck Dinner Manager" || len(task.ExecutionHistory) != 1 {
				t.Fatalf("incorrect ticket outcome: %+v", task)
			}
			break
		}
		if task.Status == workspace.TaskStatusFailed || time.Now().After(deadline) {
			t.Fatalf("ticket: %s %s %s %s", task.Status, task.Error, task.CurrentRunID, workspace.FirstTaskRecipe(&task))
		}
		time.Sleep(30 * time.Millisecond)
	}
	_, view := f.look("GET", "", "")
	if view["work"].([]any)[0].(map[string]any)["state"] != "review" {
		t.Fatal(view)
	}
	note, err := f.builder.sessionStore.GetNote(t.Context(), f.note)
	if err != nil || note.Content != projectPrompt {
		t.Fatal(err, note)
	}
}
