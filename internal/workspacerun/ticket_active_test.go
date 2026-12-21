package workspacerun

import (
	"context"
	"testing"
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
