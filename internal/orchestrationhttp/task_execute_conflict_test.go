package orchestrationhttp

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// startsFirst lets another start claim the ticket after a manual execute has
// read it and before that request saves it.
type startsFirst struct {
	workspace.Store
	t         *testing.T
	wsID      string
	taskID    string
	claimed   bool
	afterward workspace.Task
}

func (s *startsFirst) Lock(id string) func() {
	if !s.claimed {
		s.claimed = true
		if err := s.Update(s.wsID, func(ws *workspace.Workspace) error {
			return ws.MutateTask(s.taskID, func(live *workspace.Task) error {
				next := *live
				if next.Status != workspace.TaskStatusPending {
					if err := next.SetStatus(workspace.TaskStatusPending); err != nil {
						return err
					}
					workspace.ResetTaskRuntime(&next)
				}
				if err := next.StartTicketRun("run-winner", "other", time.Now()); err != nil {
					return err
				}
				// The executor's own save, which moves the ticket's version on.
				if err := live.SaveExecutionSnapshot(next); err != nil {
					return err
				}
				s.afterward = *live
				return nil
			})
		}); err != nil {
			s.t.Fatalf("the other start: %v", err)
		}
	}
	return s.Store.Lock(id)
}

// Losing that race is a conflict the caller can act on, never a server error,
// and it leaves the run that won untouched.
func TestExecuteTask_LosingToAnotherStartIsAConflict(t *testing.T) {
	for name, status := range map[string]workspace.TaskStatus{
		"first run": workspace.TaskStatusPending,
		"rerun":     workspace.TaskStatusCompleted,
	} {
		t.Run(name, func(t *testing.T) {
			task := workspace.Task{ID: "task-raced", To: "Ori", Description: "summarize workspace", Status: status}
			inner, held := newRunWorkspace(t, false, task)
			store := &startsFirst{Store: inner, t: t, wsID: held.ID, taskID: task.ID}
			model := &stubWorkspaceTaskExecutor{result: "must not run"}
			handler := NewTaskHandler(store, nil, model, nil)

			recorder := httptest.NewRecorder()
			handler.ExecuteTaskHandler(recorder, httptest.NewRequest(http.MethodPost,
				"/api/orchestration/tasks/execute", strings.NewReader(`{"task_id":"task-raced"}`)))

			if !store.claimed {
				t.Fatal("the other start never ran")
			}
			if recorder.Code != http.StatusConflict {
				t.Fatalf("status %d: %s", recorder.Code, recorder.Body)
			}
			_, got := onDisk(t, inner, held.ID, task.ID)
			if got.Status != workspace.TaskStatusInProgress || got.TicketVersion != store.afterward.TicketVersion {
				t.Fatalf("the winning run was changed: status %q version %d", got.Status, got.TicketVersion)
			}
		})
	}
}
