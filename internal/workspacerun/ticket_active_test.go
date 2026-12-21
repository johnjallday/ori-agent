package workspacerun

import (
	"context"
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestTicketRunActiveRequiresMatchingLiveExecutor(t *testing.T) {
	s := NewService(NewMemoryStore(), nil, nil, nil, nil, nil)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s.running[runKey("kitchen", "run")] = activeRun{"list", ctx, cancel}
	if !s.TicketRunActive("kitchen", "list", "run") || s.TicketRunActive("other", "list", "run") || s.TicketRunActive("kitchen", "other", "run") || s.TicketRunActive("kitchen", "list", "previous") {
		t.Fatal("active execution must match workspace, ticket and run")
	}
	cancel()
	if s.TicketRunActive("kitchen", "list", "run") {
		t.Fatal("cancelled executor still active")
	}
}

func TestTicketRunSucceededRequiresDurableSuccess(t *testing.T) {
	runs := NewMemoryStore()
	bridge, task := learningBridgeFixture(t, runs)
	result, err := bridge.ExecuteTaskRun(t.Context(), "Ori", task)
	if err != nil {
		t.Fatal(err)
	}
	check := bridge.service.TicketRunSucceeded
	if !check(t.Context(), task.WorkspaceID, task.ID, result.RunID) || check(t.Context(), task.WorkspaceID, "other", result.RunID) {
		t.Fatal("outcome did not match ticket")
	}
	if err := runs.UpdateStatus(t.Context(), task.WorkspaceID, result.RunID, RunStatusCancelled, ""); err != nil {
		t.Fatal(err)
	}
	if check(t.Context(), task.WorkspaceID, task.ID, result.RunID) {
		t.Fatal("cancelled run still succeeded")
	}
}

type failedRunBinding struct{ workspace.Store }

func (failedRunBinding) Update(string, func(*workspace.Workspace) error) error {
	return errors.New("cannot save run identity")
}

func TestTaskRunBridgeStopsOnFailedTicketBinding(t *testing.T) {
	runs := NewMemoryStore()
	bridge, task := learningBridgeFixture(t, runs)
	bridge.workspaceStore = failedRunBinding{bridge.workspaceStore}
	if _, err := bridge.ExecuteTaskRun(t.Context(), "Ori", task); err == nil {
		t.Fatal("unbound run executed")
	}
	all, err := runs.ListRuns(t.Context(), task.WorkspaceID)
	if err != nil || len(all) != 1 || all[0].Status != RunStatusFailed || all[0].StartedAt != nil {
		t.Fatalf("expected failure before execution: %+v, %v", all, err)
	}
}
