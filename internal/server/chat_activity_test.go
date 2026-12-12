package server

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestChatReceiptDoesNotDeliverLatestForEarlierRun(t *testing.T) {
	store := workspace.NewInMemoryStore()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Quotes", Agents: []string{"Mira"}})
	ws.FolderSlug = "quotes"
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	agent := ws.AgentInstances[0]
	a := workspace.ChatAssignment{Owner: "local", Agent: agent.Name, Instance: agent.ID, Node: agent.NodeID, Executor: "test", Workspace: ws.ID, Message: "m", Conversation: "c"}
	if err := a.Review(ws, "brief"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := workspace.NewTicketService(store).CreateChatTicket("id", "brief", a); err != nil {
		t.Fatal(err)
	}
	initial := workspace.TaskExecution{TaskID: "id", RunID: "a", Status: "success", ExecutedAt: time.Now(), Result: "first report"}
	later := initial
	later.RunID = "b"
	later.Result = "different report"
	if err := store.Update(ws.ID, func(w *workspace.Workspace) error {
		return w.MutateTask("id", func(task *workspace.Task) error {
			task.ExecutionHistory = []workspace.TaskExecution{initial, later}
			task.Result = later.Result
			return nil
		})
	}); err != nil {
		t.Fatal(err)
	}
	h := chatDelegation{server: &Server{Storage: &StorageSystemFacade{WorkspaceStore: store}}}
	for _, tc := range []struct{ key, user, expected string }{{runKey(initial), "local", initial.Result}, {runKey(later), "local", later.Result}, {"gone", "local", ""}, {runKey(initial), "other", ""}} {
		w := httptest.NewRecorder()
		h.result(w, chatRequest{Workspace: ws.ID, Conversation: "c", Message: "m", Run: tc.key}, tc.user, "id")
		if tc.expected == "" {
			if w.Code == 200 || strings.Contains(w.Body.String(), "report") {
				t.Fatal("returned unavailable report")
			}
			continue
		}
		var payload map[string]string
		if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil || payload["result"] != tc.expected {
			t.Fatalf("result %s: %v", w.Body.String(), err)
		}
	}
}

func TestChatReceiptProjectsBlockAndQuestion(t *testing.T) {
	task := &workspace.Task{Status: workspace.TaskStatusInProgress, Context: map[string]any{"human_loop": map[string]any{"state": "blocked", "reason": "Missing input.", "question": "Which source?"}}}
	receipt := chatReceipt(&workspace.Workspace{}, task, "")
	if receipt["status"] != "Blocked" || !strings.Contains(receipt["reason"].(string), "Which source?") {
		t.Fatalf("blocked receipt: %v", receipt)
	}
}

func TestChatStateDoesNotInferFinishFromSchedule(t *testing.T) {
	task := &workspace.Task{Schedule: &workspace.ScheduleConfig{}, ScheduleEnabled: true}
	for status, want := range map[workspace.TaskStatus]string{workspace.TaskStatusAssigned: "Scheduled", workspace.TaskStatusInProgress: "Running", workspace.TaskStatusWaitingForChoice: "Needs input", workspace.TaskStatusFailed: "Failed", workspace.TaskStatusCompleted: "Finished"} {
		task.Status = status
		if got := chatState(task, workspace.ChatAssignment{}); got != want {
			t.Errorf("%s: got %s", status, got)
		}
	}
}
