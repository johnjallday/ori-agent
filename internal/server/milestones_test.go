package server

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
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

// saveTeam saves a workspace holding the named agents and the given tickets.
func saveTeam(t *testing.T, builder *ServerBuilder, id string, agents []string, tasks ...workspace.Task) {
	t.Helper()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: id})
	ws.ID, ws.FolderSlug, ws.OwnerUserID = id, id, "local"
	for i, name := range agents {
		ws.AgentInstances = append(ws.AgentInstances, workspace.AgentInstance{ID: name, Name: name, NodeID: name, EntryPoint: i == 0})
	}
	for i := range tasks {
		tasks[i].WorkspaceID = id
	}
	ws.Tasks = tasks
	if err := builder.workspaceStore.Save(ws); err != nil {
		t.Fatalf("save workspace: %v", err)
	}
}

func waitForReached(t *testing.T, builder *ServerBuilder, questID string) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !builder.progressionEngine.HasCompleted(questID) {
		if time.Now().After(deadline) {
			t.Fatalf("%s was never reached", questID)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func paidFor(t *testing.T, builder *ServerBuilder, questID string) int64 {
	t.Helper()
	amount, ok, err := builder.economyStore.EntryAmount(context.Background(), economy.ResourceCraft, economy.RefKindQuest, questID)
	if err != nil {
		t.Fatal(err)
	}
	if !ok {
		return 0
	}
	return amount
}

// The recorded milestones whose action publishes no event of their own are
// reached on the real server from what Ori records (quests-milestones 2.0):
// two agents in one workspace, a ticket created with its agent or its schedule,
// an entry saved in the Memory station. Each pays 5 Craft once.
func TestRecordedMilestones_RealServerReachesWhatPublishesNoEvent(t *testing.T) {
	builder, handler := newDailyBriefTestServer(t)

	// One agent in a workspace is not a team.
	saveTeam(t, builder, "team", []string{"Lead"})
	if row := missionIn(getProgression(t, handler), progression.SecondAgentQuestID); row == nil || row.Status != progression.StatusAvailable ||
		row.RewardCraft != economy.CraftPerMilestone || row.Section != progression.SectionMilestones {
		t.Fatalf("with one agent: %+v", row)
	}
	// A second agent: the next list read sees it, reaches it and shows what it paid.
	saveTeam(t, builder, "team", []string{"Lead", "Writer"})
	row := missionIn(getProgression(t, handler), progression.SecondAgentQuestID)
	if row == nil || row.Status != progression.StatusCompleted || row.EarnedCraft != economy.CraftPerMilestone {
		t.Fatalf("with two agents: %+v", row)
	}
	getProgression(t, handler)
	if got := paidFor(t, builder, progression.SecondAgentQuestID); got != economy.CraftPerMilestone {
		t.Fatalf("Add a second agent paid %d", got)
	}

	// A ticket the ticket service created with its agent and its schedule.
	saveTeam(t, builder, "team", []string{"Lead", "Writer"}, workspace.Task{
		ID: "digest", Description: "Morning digest", To: "Writer", Status: workspace.TaskStatusPending,
		Schedule:        &workspace.ScheduleConfig{Type: workspace.ScheduleDaily, TimeOfDay: "08:00"},
		ScheduleEnabled: true,
	})
	builder.eventBus.Publish(workspace.NewTaskEvent(workspace.EventTicketCreated, "team", "digest", "", map[string]any{"ticket_id": "digest"}))
	waitForReached(t, builder, progression.DelegateQuestID)
	waitForReached(t, builder, progression.CreateTriggerQuestID)

	// An entry saved in the Memory station.
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/workspaces/team/memory/entries", strings.NewReader(`{"text":"Reviews go out on Fridays","type":"fact"}`))
	req.Header.Set("Content-Type", "application/json")
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("memory entry = %d %s", rec.Code, rec.Body.String())
	}
	if !builder.progressionEngine.HasCompleted(progression.MemoryQuestID) {
		t.Fatal("an entry saved in the Memory station did not reach Write to workspace memory")
	}
	for _, id := range []string{progression.DelegateQuestID, progression.CreateTriggerQuestID, progression.MemoryQuestID} {
		if got := paidFor(t, builder, id); got != economy.CraftPerMilestone {
			t.Fatalf("%s paid %d, want %d", id, got, economy.CraftPerMilestone)
		}
	}

	// Doing them again pays nothing more.
	before := craftBalance(t, builder)
	builder.eventBus.Publish(workspace.NewTaskEvent(workspace.EventTicketUpdated, "team", "digest", "", nil))
	handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, "/api/workspaces/team/memory/entries", strings.NewReader(`{"text":"A second fact"}`)))
	time.Sleep(100 * time.Millisecond)
	getProgression(t, handler)
	if got := craftBalance(t, builder); got != before {
		t.Fatalf("repeating reached milestones moved Craft from %d to %d", before, got)
	}
}

// An existing profile that had already done the recorded actions shows them
// reached when milestones ship and is paid nothing for them (D14, FR44): two
// agents in a workspace, a ticket an agent finished, a scheduled ticket and a
// memory entry, all found by the one-time startup pass. The schedule is a
// one-time one that already ran, which turns itself off: it was still set up.
func TestRecordedMilestones_RealServerUpgradeShowsThePastReachedUnpaid(t *testing.T) {
	builder, _ := newDailyBriefTestServer(t)
	saveTeam(t, builder, "team", []string{"Lead", "Writer"},
		workspace.Task{ID: "done", Description: "Finished", To: "Writer", Status: workspace.TaskStatusCompleted},
		workspace.Task{
			ID: "digest", Description: "Morning digest", To: "Writer", Status: workspace.TaskStatusPending,
			Schedule:        &workspace.ScheduleConfig{Type: workspace.ScheduleOnce},
			ScheduleEnabled: false, ExecutionCount: 1,
		})
	if err := workspace.NewMemoryStore(builder.workspaceFileStore).Append("team", workspace.MemoryEntry{
		Type: "fact", Date: "2026-11-02", Provenance: "user", Text: "Reviews go out on Fridays",
	}); err != nil {
		t.Fatal(err)
	}

	// The install as it was before this shipped.
	state := builder.onboardingMgr.GetProgression()
	delete(state.Reconciled, milestonesReconcileKey)
	for _, id := range progression.RecordedMilestoneIDs() {
		delete(state.CompletedQuests, id)
	}
	if err := builder.onboardingMgr.SetProgression(state); err != nil {
		t.Fatal(err)
	}
	before := craftBalance(t, builder)

	builder.milestonesArmed.Store(false)
	builder.finishedTickets = finishedTickets{}
	builder.initializeProgression()
	builder.completeProgressionWiring()

	reached := []string{progression.SecondAgentQuestID, progression.DelegateQuestID, "t3-agent-task-done", progression.CreateTriggerQuestID, progression.MemoryQuestID}
	for _, id := range reached {
		if !builder.progressionEngine.HasCompleted(id) {
			t.Fatalf("%s was not marked reached from what the install already had", id)
		}
		if got := paidFor(t, builder, id); got != 0 {
			t.Fatalf("%s was paid %d for the past", id, got)
		}
	}
	// What the install had not done stays open.
	if builder.progressionEngine.HasCompleted("t4-enable-skill") {
		t.Fatal("Enable a skill was marked with no skill bound")
	}
	if got := craftBalance(t, builder); got != before {
		t.Fatalf("the upgrade moved Craft from %d to %d", before, got)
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
