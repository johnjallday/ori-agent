package orchestrationhttp

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacerun"
)

type noteRunModel struct {
	service     *workspace.TicketService
	workspaceID string
	store       workspace.Store
}

func (m noteRunModel) LookupNote(_ context.Context, id string) (workspace.TicketNoteRef, error) {
	return workspace.TicketNoteRef{ID: id, WorkspaceID: m.workspaceID}, nil
}

func (m noteRunModel) ExecuteTask(ctx context.Context, _ string, task workspace.Task) (string, error) {
	if step, ok := task.Context["execution_step"].(map[string]any); ok && step["tag"] != "Analysis" {
		return "Read the meeting notes.", nil
	}
	// The payload was built before this attempt had an ID. Only the real
	// bridge can give the tool the current identity.
	if err := m.service.LinkRunNote(ctx, task.WorkspaceID, task.ID, "output", time.Now()); err != nil {
		return "", err
	}
	if err := m.store.Update(m.workspaceID, func(ws *workspace.Workspace) error {
		return ws.MutateTask(task.ID, func(current *workspace.Task) error {
			current.ScheduleEnabled, current.NextRun = false, nil
			if current.Context == nil {
				current.Context = map[string]any{}
			}
			current.Context["kanban_column_id"] = "edited"
			return nil
		})
	}); err != nil {
		return "", err
	}
	title := "Edited while running"
	_, err := m.service.Update(task.WorkspaceID, task.ID, workspace.TicketUpdateInput{Title: &title})
	return "Wrote the list.", err
}

func runWritingTicket(t *testing.T, description string) (*TaskHandler, *workspace.Task, *workspace.Task) {
	t.Helper()
	next := time.Now().Add(time.Hour)
	store, held := newRunWorkspace(t, true, workspace.Task{ID: "list", Description: description, To: "Ori", TicketState: workspace.TicketStateReady, LinkedNoteIDs: []string{"input"}, ScheduleEnabled: true, NextRun: &next})
	model := noteRunModel{workspace.NewTicketService(store), held.ID, store}
	model.service.SetNoteLookup(model)
	runs := workspacerun.NewMemoryStore()
	executors := workspacerun.NewExecutorRegistry()
	executors.Register(workspacerun.ExecutorKindOriAgent, workspacerun.NewOriAgentExecutor(model))
	service := workspacerun.NewService(runs, nil, executors, workspacerun.NewLocalEnvironmentManager(t.TempDir()), nil, nil)
	h := &TaskHandler{workspaceStore: store, taskHandler: workspacerun.NewTaskRunBridge(runs, service, store)}
	task, err := held.GetTask("list")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.executeTaskWithDependencies(held, task); err != nil {
		t.Fatal(err)
	}
	_, got := onDisk(t, store, held.ID, task.ID)
	if got.CanonicalState() != workspace.TicketStateReview || got.Description != "Edited while running" || got.CurrentRunID == "" || len(got.NoteOutputs()) != 1 || got.RunNotes[0].NoteID != "output" || !slices.Equal(got.LinkedNoteIDs, []string{"input", "output"}) {
		t.Fatalf("lost edits or output: %+v", got)
	}
	if got.ScheduleEnabled || got.NextRun != nil || got.Context["kanban_column_id"] != "edited" {
		t.Fatal("completion overwrote a schedule or board edit")
	}
	return h, task, got
}

func TestTaskRun_ReviewRetainsOutputOfEarlierStructuredStep(t *testing.T) {
	_, _, got := runWritingTicket(t, "Summarize the meeting into a note")
	if len(got.ExecutionSteps) != 3 || got.ExecutionSteps[1].RunID != got.RunNotes[0].RunID || got.ExecutionSteps[2].RunID != got.CurrentRunID || got.CurrentRunID == got.RunNotes[0].RunID {
		t.Fatalf("expected a writing step followed by a read-only summary: %+v", got.ExecutionSteps)
	}
	workspace.ResetTaskExecutionSteps(got)
	got.CurrentRunID = "retry"
	if len(got.NoteOutputs()) != 0 {
		t.Fatal("fresh plan inherited old outputs")
	}
}

func TestTaskRun_ReviewPreservesNoteLinksAndConcurrentTicketEdits(t *testing.T) {
	h, task, got := runWritingTicket(t, "Write a list")
	_, err := workspace.NewTicketService(h.workspaceStore).Transition(task.WorkspaceID, task.ID, workspace.TicketTransitionInput{To: workspace.TicketStateDone, IfVersion: got.TicketVersion})
	if err != nil {
		t.Fatal(err)
	}
	if err := h.persistTasks(task.WorkspaceID, *task); !errors.Is(err, workspace.ErrTicketVersionConflict) {
		t.Fatalf("late trace: %v", err)
	}
	_, got = onDisk(t, h.workspaceStore, task.WorkspaceID, task.ID)
	if got.CanonicalState() != workspace.TicketStateDone {
		t.Fatal("late trace undid acceptance")
	}
}
