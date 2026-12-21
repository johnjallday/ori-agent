package orchestrationhttp

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacerun"
)

type noteRunModel struct {
	service     *workspace.TicketService
	workspaceID string
}

func (m noteRunModel) LookupNote(_ context.Context, id string) (workspace.TicketNoteRef, error) {
	return workspace.TicketNoteRef{ID: id, WorkspaceID: m.workspaceID}, nil
}

func (m noteRunModel) ExecuteTask(ctx context.Context, _ string, task workspace.Task) (string, error) {
	// The payload was built before this attempt had an ID. Only the real
	// bridge can give the tool the current identity.
	if err := m.service.LinkRunNote(ctx, task.WorkspaceID, task.ID, "output"); err != nil {
		return "", err
	}
	title := "Edited while running"
	_, err := m.service.Update(task.WorkspaceID, task.ID, workspace.TicketUpdateInput{Title: &title})
	return "Wrote the list.", err
}

func TestTaskRun_ReviewPreservesNoteLinksAndConcurrentTicketEdits(t *testing.T) {
	store, held := newRunWorkspace(t, true, workspace.Task{ID: "list", Description: "Write a list", To: "Ori", TicketState: workspace.TicketStateReady, LinkedNoteIDs: []string{"input"}})
	model := noteRunModel{workspace.NewTicketService(store), held.ID}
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
	if got.CanonicalState() != workspace.TicketStateReview || got.Description != "Edited while running" || got.CurrentRunID == "" || got.RunNotes == nil || got.RunNotes.RunID != got.CurrentRunID || !slices.Equal(got.RunNotes.NoteIDs, []string{"output"}) || !slices.Equal(got.LinkedNoteIDs, []string{"input", "output"}) {
		t.Fatalf("lost edits or output: %+v", got)
	}
	_, err = model.service.Transition(held.ID, task.ID, workspace.TicketTransitionInput{To: workspace.TicketStateDone, IfVersion: got.TicketVersion})
	if err != nil {
		t.Fatal(err)
	}
	if err := h.persistTasks(held.ID, *task); !errors.Is(err, workspace.ErrTicketVersionConflict) {
		t.Fatalf("late trace: %v", err)
	}
	_, got = onDisk(t, store, held.ID, task.ID)
	if got.CanonicalState() != workspace.TicketStateDone {
		t.Fatal("late trace undid acceptance")
	}
}
