package server

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/economy"
	"github.com/johnjallday/ori-agent/internal/progression"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// saveFinishedTickets saves a workspace holding n finished tickets and one
// still open, replacing what it held before.
func saveFinishedTickets(t *testing.T, builder *ServerBuilder, n int) {
	t.Helper()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Tickets"})
	ws.ID, ws.FolderSlug, ws.OwnerUserID = "tickets", "tickets", "local"
	for i := range n {
		ws.Tasks = append(ws.Tasks, workspace.Task{
			ID: fmt.Sprintf("done-%d", i), WorkspaceID: ws.ID, Description: "Finished", Status: workspace.TaskStatusCompleted,
		})
	}
	ws.Tasks = append(ws.Tasks, workspace.Task{ID: "open", WorkspaceID: ws.ID, Description: "Open", Status: workspace.TaskStatusPending})
	if err := builder.workspaceStore.Save(ws); err != nil {
		t.Fatalf("save workspace: %v", err)
	}
}

// farmRunFinished is a Farm's run finishing: a ticket event that earns no Craft
// of its own, so the balance moves only by what the milestone pays.
func farmRunFinished(taskID, runID string) workspace.Event {
	return workspace.Event{
		Type: workspace.EventTaskCompleted, WorkspaceID: "tickets",
		Data: map[string]any{"task_id": taskID, "run_id": runID, "scheduled": true},
	}
}

func waitForMilestone(t *testing.T, handler http.Handler, ok func(*progression.QuestView) bool, what string) *progression.QuestView {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		row := missionIn(getProgression(t, handler), progression.FinishTenTicketsQuestID)
		if row != nil && ok(row) {
			return row
		}
		if time.Now().After(deadline) {
			t.Fatalf("%s never happened: %+v", what, row)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// Finish 10 tickets on the real server (quests-milestones FR40, FR41; PR 3's
// success metric): it counts the finished tickets Ori already records, is
// reached by the tenth, pays 10 Craft once, and stays reached after the
// finished tickets are removed, after a restart and after Settings' reset.
func TestFinishTenTickets_RealServerReachesAtTenPaysOnceAndStays(t *testing.T) {
	builder, handler := newDailyBriefTestServer(t)
	ctx := context.Background()

	row := missionIn(getProgression(t, handler), progression.FinishTenTicketsQuestID)
	if row == nil || row.Section != progression.SectionMilestones || row.Status != progression.StatusAvailable ||
		row.Progress != 0 || row.Target != 10 || row.RewardCraft != economy.CraftPerCountedMilestone {
		t.Fatalf("on a fresh install: %+v", row)
	}

	// Nine finished: the next ticket event counts again.
	saveFinishedTickets(t, builder, 9)
	builder.eventBus.Publish(farmRunFinished("done-0", "run-1"))
	waitForMilestone(t, handler, func(q *progression.QuestView) bool { return q.Progress == 9 }, "counting nine")
	if builder.progressionEngine.HasCompleted(progression.FinishTenTicketsQuestID) {
		t.Fatal("nine tickets reached the milestone")
	}
	before := craftBalance(t, builder)

	// The tenth reaches it, and it pays once.
	saveFinishedTickets(t, builder, 10)
	builder.eventBus.Publish(farmRunFinished("done-9", "run-2"))
	row = waitForMilestone(t, handler, func(q *progression.QuestView) bool {
		return q.Status == progression.StatusCompleted && q.EarnedCraft > 0
	}, "reaching ten")
	if row.Progress != 10 || row.Target != 10 || row.EarnedCraft != economy.CraftPerCountedMilestone {
		t.Fatalf("reached: %+v", row)
	}
	if amount, ok, err := builder.economyStore.EntryAmount(ctx, economy.ResourceCraft, economy.RefKindQuest, progression.FinishTenTicketsQuestID); err != nil || !ok || amount != economy.CraftPerCountedMilestone {
		t.Fatalf("the milestone's payment = %d, %v, %v", amount, ok, err)
	}
	if got := craftBalance(t, builder) - before; got != economy.CraftPerCountedMilestone {
		t.Fatalf("reaching ten paid %d Craft, want %d", got, economy.CraftPerCountedMilestone)
	}

	// More tickets, then the finished ones removed: still reached, paid once.
	saveFinishedTickets(t, builder, 12)
	builder.eventBus.Publish(farmRunFinished("done-11", "run-3"))
	saveFinishedTickets(t, builder, 2)
	builder.eventBus.Publish(workspace.Event{Type: workspace.EventTaskDeleted, WorkspaceID: "tickets", Data: map[string]any{"task_id": "done-5"}})
	time.Sleep(100 * time.Millisecond)
	row = missionIn(getProgression(t, handler), progression.FinishTenTicketsQuestID)
	if row == nil || row.Status != progression.StatusCompleted || row.Progress != 10 {
		t.Fatalf("after the finished tickets were removed: %+v", row)
	}
	if got := craftBalance(t, builder) - before; got != economy.CraftPerCountedMilestone {
		t.Fatalf("after more tickets the milestone has paid %d, want %d once", got, economy.CraftPerCountedMilestone)
	}

	// Settings' quest reset reopens the firsts, never a milestone (FR40).
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/progression/reset", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("reset = %d %s", rec.Code, rec.Body.String())
	}
	status := getProgression(t, handler)
	if row := missionIn(status, progression.FinishTenTicketsQuestID); row == nil || row.Status != progression.StatusCompleted {
		t.Fatalf("after the reset: %+v", row)
	}
	if status.CompletedCount != 0 || status.ResolvedCount != 0 {
		t.Fatalf("after the reset the firsts count %d done, %d resolved", status.CompletedCount, status.ResolvedCount)
	}

	// A restart reads it reached and pays nothing. (The test's routes keep the
	// engine they were built with, so the new one is read directly.)
	builder.finishedTickets = finishedTickets{}
	builder.milestoneEarned = milestoneEarned{}
	builder.initializeProgression()
	builder.completeProgressionWiring()
	row = missionIn(builder.progressionEngine.Status(), progression.FinishTenTicketsQuestID)
	if row == nil || row.Status != progression.StatusCompleted || row.EarnedCraft != economy.CraftPerCountedMilestone {
		t.Fatalf("after a restart: %+v", row)
	}
	if got := craftBalance(t, builder) - before; got != economy.CraftPerCountedMilestone {
		t.Fatalf("a reset or restart changed what the milestone paid: %d", got)
	}
}

// An install already past ten finished tickets when milestones ship shows the
// milestone reached and is paid nothing for it, then or later (D14, FR44).
func TestFinishTenTickets_RealServerUpgradePastTenPaysNothing(t *testing.T) {
	builder, _ := newDailyBriefTestServer(t)
	ctx := context.Background()
	saveFinishedTickets(t, builder, 12)

	// The install as it was before this shipped: its backfill long done, the
	// milestones pass not yet run.
	state := builder.onboardingMgr.GetProgression()
	delete(state.Reconciled, milestonesReconcileKey)
	delete(state.CompletedQuests, progression.FinishTenTicketsQuestID)
	if err := builder.onboardingMgr.SetProgression(state); err != nil {
		t.Fatal(err)
	}
	before := craftBalance(t, builder)

	builder.finishedTickets = finishedTickets{}
	builder.initializeProgression()
	builder.completeProgressionWiring()
	if !builder.progressionEngine.HasCompleted(progression.FinishTenTicketsQuestID) {
		t.Fatal("twelve finished tickets did not mark the milestone reached")
	}
	builder.eventBus.Publish(farmRunFinished("done-0", "run-1"))
	time.Sleep(100 * time.Millisecond)

	// The test's routes keep the engine they were built with; read the new one.
	row := missionIn(builder.progressionEngine.Status(), progression.FinishTenTicketsQuestID)
	if row == nil || row.Status != progression.StatusCompleted || row.EarnedCraft != 0 || row.Progress != 10 {
		t.Fatalf("an upgraded install past ten shows %+v, want reached with nothing earned", row)
	}
	if paid, err := builder.economyStore.HasEntry(ctx, economy.ResourceCraft, economy.RefKindQuest, progression.FinishTenTicketsQuestID); err != nil || paid {
		t.Fatalf("the milestone was paid for history: %v, %v", paid, err)
	}
	if got := craftBalance(t, builder); got != before {
		t.Fatalf("Craft moved from %d to %d", before, got)
	}
}

// The count is kept, not read on every poll: a ticket finished on disk with no
// event leaves the list where it was until the next ticket event.
func TestFinishTenTickets_CountIsKeptBetweenPolls(t *testing.T) {
	builder, handler := newDailyBriefTestServer(t)
	saveFinishedTickets(t, builder, 3)
	builder.eventBus.Publish(farmRunFinished("done-0", "run-1"))
	waitForMilestone(t, handler, func(q *progression.QuestView) bool { return q.Progress == 3 }, "counting three")

	saveFinishedTickets(t, builder, 5)
	for range 3 {
		if row := missionIn(getProgression(t, handler), progression.FinishTenTicketsQuestID); row.Progress != 3 {
			t.Fatalf("a poll counted again: %+v", row)
		}
	}
	builder.eventBus.Publish(workspace.Event{Type: workspace.EventTaskDeleted, WorkspaceID: "tickets", Data: map[string]any{"task_id": "gone"}})
	waitForMilestone(t, handler, func(q *progression.QuestView) bool { return q.Progress == 5 }, "counting after a ticket event")
}
