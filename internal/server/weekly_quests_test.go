package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/economy"
	"github.com/johnjallday/ori-agent/internal/progression"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// movableClock is the quest engine's clock in these tests. Event subscribers
// read it from their own goroutines, so it is guarded.
type movableClock struct {
	mu sync.Mutex
	at time.Time
}

func (c *movableClock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.at
}

func (c *movableClock) set(at time.Time) {
	c.mu.Lock()
	c.at = at
	c.mu.Unlock()
}

func getProgression(t *testing.T, handler http.Handler) progression.Status {
	t.Helper()
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/progression", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/progression = %d %s", rec.Code, rec.Body.String())
	}
	var status progression.Status
	if err := json.Unmarshal(rec.Body.Bytes(), &status); err != nil {
		t.Fatalf("decode status: %v", err)
	}
	return status
}

func missionIn(status progression.Status, id string) *progression.QuestView {
	for _, q := range status.Missions {
		if q.ID == id {
			q := q
			return &q
		}
	}
	return nil
}

func handRun(taskID, runID string, scheduled bool) workspace.Event {
	return workspace.Event{
		Type: workspace.EventTaskCompleted, WorkspaceID: "tickets",
		Data: map[string]any{"task_id": taskID, "run_id": runID, "scheduled": scheduled},
	}
}

// The ticket quest's whole path on the real server: hand-run tickets published
// on the real event bus count once each, two pay 5 Craft once for the week, and
// the clock moved past Monday reopens the quest and keeps the Craft
// (quests-this-week FR30-FR33, FR36, FR37; PRD success metric for PR 2). The
// clock is the builder's injected one.
func TestWeeklyQuests_RealServerPaysTheTicketQuestOncePerWeek(t *testing.T) {
	clock := &movableClock{at: time.Date(2026, 12, 2, 10, 0, 0, 0, time.Local)} // a Wednesday
	builder, handler := newDailyBriefTestServerWithHome(t, "", func(b *ServerBuilder) {
		b.progressionNow = clock.now
	})
	if builder.economyService == nil || !builder.economyService.Available() {
		t.Fatal("expected the economy to be wired")
	}
	ctx := context.Background()

	// No workspace with an agent: the quest cannot apply, and there is no week.
	if status := getProgression(t, handler); status.Week != nil || missionIn(status, progression.FinishTwoTicketsQuestID) != nil {
		t.Fatalf("a ticket quest showed with nowhere to run a ticket: %+v", status.Week)
	}

	tickets := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Tickets"})
	tickets.ID = "tickets"
	tickets.FolderSlug = "tickets"
	tickets.OwnerUserID = "local"
	tickets.AgentInstances = []workspace.AgentInstance{{ID: "lead", Name: "Lead", NodeID: "lead", EntryPoint: true}}
	if err := builder.workspaceStore.Save(tickets); err != nil {
		t.Fatalf("save workspace: %v", err)
	}
	status := getProgression(t, handler)
	quest := missionIn(status, progression.FinishTwoTicketsQuestID)
	if quest == nil || quest.Section != progression.SectionThisWeek || quest.Progress != 0 || quest.Target != 2 ||
		quest.RewardCraft != economy.CraftPerWeeklyQuest || quest.Status != progression.StatusAvailable {
		t.Fatalf("the ticket quest on a workspace with an agent = %+v", quest)
	}
	if status.Week == nil || status.Week.Key != "2026-11-30" || status.Week.Total != 1 || status.Week.Earned != 0 {
		t.Fatalf("week = %+v", status.Week)
	}

	// The same ticket twice, then a second ticket, all by hand.
	builder.eventBus.Publish(handRun("task-a", "run-1", false))
	builder.eventBus.Publish(handRun("task-a", "run-2", false))
	builder.eventBus.Publish(handRun("task-b", "run-3", false))
	deadline := time.Now().Add(10 * time.Second)
	for {
		quest = missionIn(getProgression(t, handler), progression.FinishTwoTicketsQuestID)
		if quest != nil && quest.Status == progression.StatusCompleted {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("two hand-run tickets never earned the quest: %+v", quest)
		}
		time.Sleep(20 * time.Millisecond)
	}
	if quest.Progress != 2 {
		t.Fatalf("earned quest progress = %d", quest.Progress)
	}
	acts := 0
	for range builder.onboardingMgr.GetProgression().WeeklyActs {
		acts++
	}
	if acts != 2 {
		t.Fatalf("saved %d acts for two different tickets, one finished twice", acts)
	}
	paidRef := progression.FinishTwoTicketsQuestID + "@2026-11-30"
	if amount, ok, err := builder.economyStore.EntryAmount(ctx, economy.ResourceCraft, economy.RefKindQuest, paidRef); err != nil || !ok || amount != economy.CraftPerWeeklyQuest {
		t.Fatalf("the week's payment = %d, %v, %v; want %d", amount, ok, err, economy.CraftPerWeeklyQuest)
	}
	// The economy credits each hand-run ticket on its own subscriber; wait for
	// all three runs so the balance below is settled.
	for _, ref := range []string{"task-a@run-1", "task-a@run-2", "task-b@run-3"} {
		for {
			if paid, err := builder.economyStore.HasEntry(ctx, economy.ResourceCraft, economy.RefKindTask, ref); err == nil && paid {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("the economy never credited %s", ref)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
	before := craftBalance(t, builder)

	// Past Monday 00:00 the quest is open again; the Craft already earned stays.
	clock.set(time.Date(2026, 12, 7, 0, 0, 0, 0, time.Local))
	status = getProgression(t, handler)
	quest = missionIn(status, progression.FinishTwoTicketsQuestID)
	if quest == nil || quest.Status != progression.StatusAvailable || quest.Progress != 0 || status.Week.Key != "2026-12-07" {
		t.Fatalf("after Monday: %+v in week %+v", quest, status.Week)
	}
	if got := craftBalance(t, builder); got != before {
		t.Fatalf("the week turning changed Craft from %d to %d", before, got)
	}

	// A restart, back in the earned week, pays nothing more: the startup pass
	// asks again and the economy has already paid that week.
	clock.set(time.Date(2026, 12, 4, 9, 0, 0, 0, time.Local))
	builder.initializeProgression()
	builder.completeProgressionWiring()
	if q := missionIn(builder.progressionEngine.Status(), progression.FinishTwoTicketsQuestID); q == nil || q.Status != progression.StatusCompleted {
		t.Fatalf("after a restart the earned week shows %+v", q)
	}
	if got := craftBalance(t, builder); got != before {
		t.Fatalf("a restart changed Craft from %d to %d", before, got)
	}
	if paid, err := builder.economyStore.HasEntry(ctx, economy.ResourceCraft, economy.RefKindQuest, progression.FinishTwoTicketsQuestID+"@2026-12-07"); err != nil || paid {
		t.Fatalf("the new week was paid without an act: %v, %v", paid, err)
	}
}

// A ticket run by a Farm is not a ticket the person ran, so it never counts
// toward Finish two tickets; a failed run is not a finished one (FR37).
func TestWeeklyQuests_OnlyHandRunTicketsCount(t *testing.T) {
	engine := progression.New(nil, progression.WithGraph(progression.PersonalAssistantGraph()))
	if countHandRunTicket(engine, handRun("farm-task", "run-1", true)) {
		t.Fatal("a Farm's run counted")
	}
	failed := handRun("task-a", "run-1", false)
	failed.Type = workspace.EventTaskFailed
	if countHandRunTicket(engine, failed) {
		t.Fatal("a failed run counted")
	}
	if !countHandRunTicket(engine, handRun("task-a", "run-1", false)) {
		t.Fatal("a hand-run ticket did not count")
	}
	if countHandRunTicket(engine, handRun("task-a", "run-2", false)) {
		t.Fatal("the same ticket counted twice in a week")
	}
}

// Finish two tickets applies where a ticket can be run: an active workspace,
// not a group, with an agent (FR38).
func TestCanRunTickets(t *testing.T) {
	withAgent := func(id, kind string) *workspace.Workspace {
		ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: id})
		ws.ID, ws.Kind = id, kind
		ws.AgentInstances = []workspace.AgentInstance{{ID: "a", Name: "A", NodeID: "a"}}
		return ws
	}
	empty := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "empty"})
	trashed := withAgent("trashed", "")
	trashed.Status = workspace.StatusTrashed

	if canRunTickets(nil) || canRunTickets(fakeStarterSource{}) {
		t.Fatal("no workspaces can run tickets")
	}
	if canRunTickets(fakeStarterSource{"empty": empty, "group": withAgent("group", "group"), "trashed": trashed}) {
		t.Fatal("a workspace with no agent, a group or a trashed workspace can run tickets")
	}
	if !canRunTickets(fakeStarterSource{"work": withAgent("work", "")}) {
		t.Fatal("a workspace with an agent cannot run tickets")
	}
}
