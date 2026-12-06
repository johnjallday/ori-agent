package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/dailybriefhttp"
	"github.com/johnjallday/ori-agent/internal/economy"
	"github.com/johnjallday/ori-agent/internal/progression"
	"github.com/johnjallday/ori-agent/internal/userprofile"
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

// Read three Daily Briefs counts briefs by the day each is for: the same day's
// brief read again counts once, and three different days finish it (FR33).
func TestWeeklyQuests_BriefReadsCountOncePerDay(t *testing.T) {
	engine := progression.New(nil, progression.WithGraph(progression.PersonalAssistantGraph()))
	seen := func(day, revision string) dailybriefhttp.BriefSeen {
		return dailybriefhttp.BriefSeen{UserID: "local", WorkspaceID: "hq", RevisionID: revision, LocalDate: day}
	}
	if !countBriefRead(engine, seen("2026-12-01", "rev-1")) {
		t.Fatal("the first brief did not count")
	}
	// The same day's brief, opened again or regenerated, is the same brief.
	if countBriefRead(engine, seen("2026-12-01", "rev-1")) || countBriefRead(engine, seen("2026-12-01", "rev-2")) {
		t.Fatal("one day's brief counted twice")
	}
	if countBriefRead(engine, seen("", "")) {
		t.Fatal("a report naming no brief counted")
	}
	// With no date, the revision names the brief.
	if !countBriefRead(engine, seen("", "rev-9")) {
		t.Fatal("a brief named only by its revision did not count")
	}
	if !countBriefRead(engine, seen("2026-12-02", "rev-3")) {
		t.Fatal("a second day's brief did not count")
	}
}

// The panel's report counts toward Read three Daily Briefs on the real server,
// once per brief, and still finishes Read your first Daily Brief exactly as
// before (quests-this-week 2.0 boundary).
func TestWeeklyQuests_RealServerCountsABriefAndKeepsTheFirst(t *testing.T) {
	builder, handler := newDailyBriefTestServer(t)
	engine := builder.progressionEngine
	if rec := postMeetAssistantHire(t, handler); rec.Code != http.StatusCreated {
		t.Fatalf("hire status=%d body=%s", rec.Code, rec.Body.String())
	}
	state := activateTestRelationshipWithHQ(t, builder, handler, userprofile.LocalUserID)
	quest := missionIn(getProgression(t, handler), progression.ReadThreeBriefsQuestID)
	if quest == nil || quest.Progress != 0 || quest.Target != 3 || quest.ActionURL == "" {
		t.Fatalf("with an HQ the brief quest = %+v", quest)
	}
	generateTestBrief(t, builder, state.HQWorkspaceID)
	before := craftBalance(t, builder)

	for range 2 {
		if !postBriefSeen(t, handler) {
			t.Fatal("the panel's report was refused")
		}
	}
	if !engine.HasCompleted(progression.FirstBriefQuestID) {
		t.Fatal("Read your first Daily Brief no longer completes from the panel")
	}
	if got := craftBalance(t, builder) - before; got != economy.CraftPerStarterQuest {
		t.Fatalf("the brief paid %d Craft, want the first's %d alone", got, economy.CraftPerStarterQuest)
	}
	if quest := missionIn(getProgression(t, handler), progression.ReadThreeBriefsQuestID); quest == nil || quest.Progress != 1 || quest.Status != progression.StatusAvailable {
		t.Fatalf("one brief shown twice = %+v, want 1 of 3", quest)
	}
}

// Review a Farm's results on the real server: shown only with a Farm, linked
// to the Farm with new results, finished by opening them through the harvest
// endpoint, and not by opening a result with nothing new (FR33, FR37, FR38).
func TestWeeklyQuests_RealServerReviewsAFarm(t *testing.T) {
	builder, handler := newDailyBriefTestServer(t)
	ctx := context.Background()
	if quest := missionIn(getProgression(t, handler), progression.ReviewFarmResultsQuestID); quest != nil {
		t.Fatalf("a profile with no Farm shows the Farm quest: %+v", quest)
	}

	farmWS := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "News"})
	farmWS.ID, farmWS.FolderSlug, farmWS.OwnerUserID = "news", "news", "local"
	farmWS.Tasks = []workspace.Task{{
		ID: "digest", WorkspaceID: "news", Description: "Morning digest", Status: workspace.TaskStatusPending,
		Schedule:        &workspace.ScheduleConfig{Type: workspace.ScheduleDaily, TimeOfDay: "08:00"},
		ScheduleEnabled: true,
	}}
	if err := builder.workspaceStore.Save(farmWS); err != nil {
		t.Fatalf("save Farm workspace: %v", err)
	}
	builder.weeklyFarms.forget()
	quest := missionIn(getProgression(t, handler), progression.ReviewFarmResultsQuestID)
	if quest == nil || quest.Target != 1 || quest.ActionURL != "" || quest.Status != progression.StatusAvailable {
		t.Fatalf("a Farm with nothing new to open = %+v", quest)
	}

	harvest := func() int {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/api/economy/harvest", strings.NewReader(`{"workspace_id":"news","task_id":"digest"}`))
		req.Header.Set("Content-Type", "application/json")
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("harvest status=%d body=%s", rec.Code, rec.Body.String())
		}
		var got struct {
			Banked int `json:"banked"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &got)
		return got.Banked
	}
	// Nothing new to open: not a review.
	if banked := harvest(); banked != 0 {
		t.Fatalf("banked %d with nothing pending", banked)
	}
	if quest := missionIn(getProgression(t, handler), progression.ReviewFarmResultsQuestID); quest.Status != progression.StatusAvailable {
		t.Fatalf("opening a Farm with nothing new finished the quest: %+v", quest)
	}

	if _, err := builder.economyStore.AddPending(ctx, economy.PendingRun{TaskID: "digest", WorkspaceID: "news", RunKey: "run-1"}); err != nil {
		t.Fatalf("add pending run: %v", err)
	}
	builder.weeklyFarms.forget()
	quest = missionIn(getProgression(t, handler), progression.ReviewFarmResultsQuestID)
	if quest.ActionURL != "/workspaces/news?result=1&task=digest" {
		t.Fatalf("the Farm quest links %q, want the Farm's result", quest.ActionURL)
	}
	before := craftBalance(t, builder)
	if banked := harvest(); banked != 1 {
		t.Fatalf("banked %d, want the one new run", banked)
	}
	quest = missionIn(getProgression(t, handler), progression.ReviewFarmResultsQuestID)
	if quest.Status != progression.StatusCompleted || quest.Progress != 1 {
		t.Fatalf("after opening new results: %+v", quest)
	}
	harvest()
	if got := craftBalance(t, builder) - before; got != economy.CraftPerWeeklyQuest {
		t.Fatalf("the review paid %d Craft, want %d once", got, economy.CraftPerWeeklyQuest)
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
