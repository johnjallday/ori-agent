package economy

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// fakeTasks is a TaskSource with no workspace store behind it, so the service's
// rules can be exercised without building a workspace tree.
type fakeTasks struct {
	farms          []FarmTask
	farmsErr       error
	completedTasks int64
	countErr       error
}

func (f *fakeTasks) Farms() ([]FarmTask, error) { return f.farms, f.farmsErr }

func (f *fakeTasks) Task(workspaceID, taskID string) (FarmTask, bool) {
	for _, farm := range f.farms {
		if farm.WorkspaceID == workspaceID && farm.TaskID == taskID {
			return farm, true
		}
	}
	return FarmTask{}, false
}

func (f *fakeTasks) CountCompletedTasks() (int64, error) { return f.completedTasks, f.countErr }

type fakeSettings struct {
	creativeMode bool
	dailyEnergy  int64
}

func (f *fakeSettings) EconomyCreativeMode() bool       { return f.creativeMode }
func (f *fakeSettings) EconomyDailyEnergyTokens() int64 { return f.dailyEnergy }

type fakeEnergy struct{ tokens int64 }

func (f *fakeEnergy) TokensUsedToday() int64 { return f.tokens }

// clock is a controllable time source, so the hourly cap and the duplicate
// window can be tested without sleeping.
type clock struct{ at time.Time }

func (c *clock) now() time.Time { return c.at }

func (c *clock) advance(d time.Duration) { c.at = c.at.Add(d) }

func newService(t *testing.T) (*Service, *clock, *fakeTasks) {
	t.Helper()
	store := newLedger(t)
	tasks := &fakeTasks{}
	service := NewService(store, tasks, nil, nil)
	c := &clock{at: time.Date(2026, time.September, 9, 10, 0, 0, 0, time.UTC)}
	service.SetClock(c.now)
	return service, c, tasks
}

func messageSent(id, fingerprint string) workspace.Event {
	return workspace.Event{
		ID:          id,
		Type:        workspace.EventMessageSent,
		WorkspaceID: "ws1",
		Data:        map[string]any{"agent": "Atlas", "message_fingerprint": fingerprint},
	}
}

func taskCompleted(runID string, scheduled bool) workspace.Event {
	return workspace.Event{
		Type:        workspace.EventTaskCompleted,
		WorkspaceID: "ws1",
		Timestamp:   time.Date(2026, time.September, 9, 10, 0, 0, 0, time.UTC),
		Data: map[string]any{
			"task_id":   "task-1",
			"scheduled": scheduled,
			"run_id":    runID,
		},
	}
}

func balancesOf(t *testing.T, s *Service) Balances {
	t.Helper()
	overview, err := s.Overview(context.Background())
	if err != nil {
		t.Fatalf("overview: %v", err)
	}
	return Balances{Craft: overview.Craft, Harvest: overview.Harvest}
}

func TestChatMessageEarnsCraft(t *testing.T) {
	service, _, _ := newService(t)

	service.HandleEvent(messageSent("event-1", "abc"))

	if got := balancesOf(t, service).Craft; got != CraftPerChatMessage {
		t.Fatalf("craft = %d, want %d", got, CraftPerChatMessage)
	}
}

// Replaying the same event pays once (FR3).
func TestChatMessageIsCreditedOncePerEvent(t *testing.T) {
	service, clk, _ := newService(t)

	service.HandleEvent(messageSent("event-1", "abc"))
	clk.advance(ChatDuplicateWindow + time.Second) // past the duplicate window
	service.HandleEvent(messageSent("event-1", "abc"))

	if got := balancesOf(t, service).Craft; got != CraftPerChatMessage {
		t.Fatalf("craft = %d after replaying one event, want %d", got, CraftPerChatMessage)
	}
}

// The same message twice in a row inside the window earns nothing (FR6).
func TestDuplicateChatMessageInsideTheWindowEarnsNothing(t *testing.T) {
	service, clk, _ := newService(t)

	service.HandleEvent(messageSent("event-1", "same"))
	clk.advance(ChatDuplicateWindow - time.Second)
	service.HandleEvent(messageSent("event-2", "same"))

	if got := balancesOf(t, service).Craft; got != CraftPerChatMessage {
		t.Fatalf("craft = %d, want %d — the duplicate should have earned nothing", got, CraftPerChatMessage)
	}

	// Past the window the same text is ordinary work again.
	clk.advance(ChatDuplicateWindow + time.Second)
	service.HandleEvent(messageSent("event-3", "same"))
	if got := balancesOf(t, service).Craft; got != 2*CraftPerChatMessage {
		t.Fatalf("craft = %d, want %d — a repeat outside the window earns", got, 2*CraftPerChatMessage)
	}
}

// A different message inside the window is not a duplicate.
func TestDifferentChatMessageInsideTheWindowEarns(t *testing.T) {
	service, clk, _ := newService(t)

	service.HandleEvent(messageSent("event-1", "first"))
	clk.advance(time.Second)
	service.HandleEvent(messageSent("event-2", "second"))

	if got := balancesOf(t, service).Craft; got != 2*CraftPerChatMessage {
		t.Fatalf("craft = %d, want %d", got, 2*CraftPerChatMessage)
	}
}

func TestChatCraftStopsAtTheHourlyCap(t *testing.T) {
	service, clk, _ := newService(t)

	// Well past the cap, each message distinct so the duplicate window is not
	// what is being measured.
	for i := 0; i < int(ChatCraftHourlyCap)+10; i++ {
		service.HandleEvent(messageSent(
			"event-"+time.Duration(i).String(),
			"message-"+time.Duration(i).String(),
		))
		clk.advance(time.Second)
	}

	if got := balancesOf(t, service).Craft; got != ChatCraftHourlyCap {
		t.Fatalf("craft = %d, want the cap %d", got, ChatCraftHourlyCap)
	}

	// The next hour starts a fresh allowance.
	clk.advance(time.Hour)
	service.HandleEvent(messageSent("event-next-hour", "fresh"))
	if got := balancesOf(t, service).Craft; got != ChatCraftHourlyCap+CraftPerChatMessage {
		t.Fatalf("craft = %d after the hour rolled over, want %d",
			got, ChatCraftHourlyCap+CraftPerChatMessage)
	}
}

func TestHandRunTaskEarnsCraft(t *testing.T) {
	service, _, _ := newService(t)

	service.HandleEvent(taskCompleted("run-1", false))

	balances := balancesOf(t, service)
	if balances.Craft != CraftPerManualTask {
		t.Fatalf("craft = %d, want %d", balances.Craft, CraftPerManualTask)
	}
	if balances.Harvest != 0 {
		t.Fatalf("harvest = %d, want 0 — a hand-run task is not Farm output", balances.Harvest)
	}
}

// A Farm run earns nothing until its result is opened (FR10, FR13).
func TestFarmRunCreatesPendingHarvestAndNoCraft(t *testing.T) {
	ctx := context.Background()
	service, _, tasks := newService(t)
	tasks.farms = []FarmTask{{
		WorkspaceID:     "ws1",
		TaskID:          "task-1",
		Name:            "Inbox triage",
		Schedule:        &workspace.ScheduleConfig{Type: workspace.ScheduleDaily, TimeOfDay: "09:00"},
		ScheduleEnabled: true,
	}}

	service.HandleEvent(taskCompleted("run-1", true))

	balances := balancesOf(t, service)
	if balances.Craft != 0 {
		t.Fatalf("craft = %d, want 0 — a Farm run never earns Craft", balances.Craft)
	}
	if balances.Harvest != 0 {
		t.Fatalf("harvest = %d, want 0 — nothing has been opened yet", balances.Harvest)
	}

	overview, err := service.Overview(ctx)
	if err != nil {
		t.Fatalf("overview: %v", err)
	}
	if overview.PendingByWorkspace["ws1"] != 1 {
		t.Fatalf("pending for ws1 = %d, want 1", overview.PendingByWorkspace["ws1"])
	}
	if len(overview.Farms) != 1 || overview.Farms[0].PendingHarvest != 1 {
		t.Fatalf("farms = %+v, want one Farm with 1 pending", overview.Farms)
	}
	if overview.Farms[0].TierName != "Daily" {
		t.Fatalf("farm tier name = %q, want Daily", overview.Farms[0].TierName)
	}
}

// Two runs of the same Farm pile up; opening the result banks both at once.
func TestOpeningAFarmResultBanksEveryPendingRun(t *testing.T) {
	ctx := context.Background()
	service, _, _ := newService(t)

	service.HandleEvent(taskCompleted("run-1", true))
	service.HandleEvent(taskCompleted("run-2", true))

	result, err := service.BankPendingForTask(ctx, "ws1", "task-1")
	if err != nil {
		t.Fatalf("bank: %v", err)
	}
	if result.Banked != 2 {
		t.Fatalf("banked = %d, want 2", result.Banked)
	}
	if result.Harvest != 2*HarvestPerFarmRun {
		t.Fatalf("harvest = %d, want %d", result.Harvest, 2*HarvestPerFarmRun)
	}
}

func TestBankingAnAlreadyOpenedResultIsANoOp(t *testing.T) {
	ctx := context.Background()
	service, _, _ := newService(t)

	service.HandleEvent(taskCompleted("run-1", true))
	if _, err := service.BankPendingForTask(ctx, "ws1", "task-1"); err != nil {
		t.Fatalf("first bank: %v", err)
	}

	result, err := service.BankPendingForTask(ctx, "ws1", "task-1")
	if err != nil {
		t.Fatalf("second bank: %v", err)
	}
	if result.Banked != 0 {
		t.Fatalf("banked = %d on a second open, want 0", result.Banked)
	}
	if result.Harvest != HarvestPerFarmRun {
		t.Fatalf("harvest = %d, want %d — the second open paid again", result.Harvest, HarvestPerFarmRun)
	}
}

// Banking a Farm that never ran is a success that pays nothing (FR26).
func TestBankingWithNothingPendingSucceeds(t *testing.T) {
	service, _, _ := newService(t)

	result, err := service.BankPendingForTask(context.Background(), "ws1", "task-unrun")
	if err != nil {
		t.Fatalf("bank: %v", err)
	}
	if result.Banked != 0 || result.Harvest != 0 {
		t.Fatalf("result = %+v, want an empty, successful harvest", result)
	}
}

// Deleting a task drops its uncollected runs without paying (FR12).
func TestDeletingATaskDropsItsPendingHarvest(t *testing.T) {
	ctx := context.Background()
	service, _, _ := newService(t)

	service.HandleEvent(taskCompleted("run-1", true))
	service.HandleEvent(workspace.Event{
		Type:        workspace.EventTaskDeleted,
		WorkspaceID: "ws1",
		Data:        map[string]any{"task_id": "task-1"},
	})

	overview, err := service.Overview(ctx)
	if err != nil {
		t.Fatalf("overview: %v", err)
	}
	if len(overview.PendingByWorkspace) != 0 {
		t.Fatalf("pending = %v, want empty", overview.PendingByWorkspace)
	}
	if overview.Harvest != 0 {
		t.Fatalf("harvest = %d, want 0 — deleting a task paid out", overview.Harvest)
	}
}

// Failed, timed-out, cancelled, and blocked runs earn nothing (FR9). They earn
// nothing structurally: they publish their own event types, and the service only
// listens for completion.
func TestUnsuccessfulRunsEarnNothing(t *testing.T) {
	service, _, _ := newService(t)

	for _, eventType := range []workspace.EventType{
		workspace.EventTaskFailed,
		workspace.EventTaskTimeout,
		workspace.EventTaskBlocked,
	} {
		service.HandleEvent(workspace.Event{
			Type:        eventType,
			WorkspaceID: "ws1",
			Data:        map[string]any{"task_id": "task-1", "scheduled": true},
		})
	}

	balances := balancesOf(t, service)
	if balances.Craft != 0 || balances.Harvest != 0 {
		t.Fatalf("balances = %+v, want everything at zero", balances)
	}
}

func TestBackfillGrantsCraftForWorkAlreadyDone(t *testing.T) {
	ctx := context.Background()
	service, _, tasks := newService(t)
	tasks.completedTasks = 4 // 4 x 5 Craft = 20

	if err := service.Backfill(ctx); err != nil {
		t.Fatalf("backfill: %v", err)
	}

	if got := balancesOf(t, service).Craft; got != 4*CraftPerManualTask {
		t.Fatalf("craft = %d, want %d", got, 4*CraftPerManualTask)
	}
}

func TestBackfillIsCappedAndRunsOnce(t *testing.T) {
	ctx := context.Background()
	service, _, tasks := newService(t)
	tasks.completedTasks = 10_000

	if err := service.Backfill(ctx); err != nil {
		t.Fatalf("first backfill: %v", err)
	}
	if got := balancesOf(t, service).Craft; got != BackfillGrantCap {
		t.Fatalf("craft = %d, want the cap %d", got, BackfillGrantCap)
	}

	// A restart must not grant again.
	tasks.completedTasks = 20_000
	if err := service.Backfill(ctx); err != nil {
		t.Fatalf("second backfill: %v", err)
	}
	if got := balancesOf(t, service).Craft; got != BackfillGrantCap {
		t.Fatalf("craft = %d after a second backfill, want %d", got, BackfillGrantCap)
	}
}

// An install with no history still gets a backfill entry, so the guard holds and
// the next restart does not try again (FR32).
func TestBackfillOnAFreshInstallGrantsNothingButStillGuards(t *testing.T) {
	ctx := context.Background()
	service, _, _ := newService(t)

	if err := service.Backfill(ctx); err != nil {
		t.Fatalf("backfill: %v", err)
	}
	if got := balancesOf(t, service).Craft; got != 0 {
		t.Fatalf("craft = %d on a fresh install, want 0", got)
	}

	has, err := service.store.HasReason(ctx, ReasonBackfill)
	if err != nil {
		t.Fatalf("has reason: %v", err)
	}
	if !has {
		t.Fatal("a zero grant left no guard entry, so the backfill would run again")
	}
}

// Every Farm that predates the feature gets a free build entry, so it shows its
// badge and is never charged for a build it made before there was a price (FR33).
func TestBackfillGrandfathersExistingFarms(t *testing.T) {
	ctx := context.Background()
	service, _, tasks := newService(t)
	tasks.farms = []FarmTask{
		{WorkspaceID: "ws1", TaskID: "task-1", Name: "Inbox triage"},
		{WorkspaceID: "ws2", TaskID: "task-2", Name: "Weekly report"},
	}

	if err := service.Backfill(ctx); err != nil {
		t.Fatalf("backfill: %v", err)
	}

	for _, taskID := range []string{"task-1", "task-2"} {
		has, err := service.store.HasEntry(ctx, ResourceCraft, RefKindBuild, taskID)
		if err != nil {
			t.Fatalf("has entry for %s: %v", taskID, err)
		}
		if !has {
			t.Fatalf("%s was not grandfathered", taskID)
		}
	}
	if got := balancesOf(t, service).Craft; got != 0 {
		t.Fatalf("craft = %d, want 0 — grandfathering grants nothing", got)
	}
}

func TestOverviewReportsCreativeModeAndEnergy(t *testing.T) {
	service, _, _ := newService(t)
	service.SetSettingsSource(&fakeSettings{creativeMode: true, dailyEnergy: 2_000_000})
	service.SetEnergySource(&fakeEnergy{tokens: 142_000})

	overview, err := service.Overview(context.Background())
	if err != nil {
		t.Fatalf("overview: %v", err)
	}
	if !overview.CreativeMode {
		t.Fatal("creative mode is not reported")
	}
	if overview.Energy.UsedToday != 142_000 {
		t.Fatalf("energy used today = %d, want 142000", overview.Energy.UsedToday)
	}
	if overview.Energy.DailyFigure != 2_000_000 {
		t.Fatalf("energy daily figure = %d, want 2000000", overview.Energy.DailyFigure)
	}
}

// Without settings or a cost tracker the gauge reads zero against the default
// figure rather than dividing by nothing.
func TestOverviewEnergyFallsBackToTheDefaultFigure(t *testing.T) {
	service, _, _ := newService(t)

	overview, err := service.Overview(context.Background())
	if err != nil {
		t.Fatalf("overview: %v", err)
	}
	if overview.Energy.UsedToday != 0 {
		t.Fatalf("energy used today = %d, want 0", overview.Energy.UsedToday)
	}
	if overview.Energy.DailyFigure != DefaultDailyEnergyTokens {
		t.Fatalf("energy daily figure = %d, want %d", overview.Energy.DailyFigure, DefaultDailyEnergyTokens)
	}
}

// One unreadable workspace must cost the map its Farm badges, not the whole HUD.
func TestOverviewSurvivesAFailedFarmListing(t *testing.T) {
	service, _, tasks := newService(t)
	tasks.farmsErr = context.DeadlineExceeded

	service.HandleEvent(messageSent("event-1", "abc"))

	overview, err := service.Overview(context.Background())
	if err != nil {
		t.Fatalf("overview: %v", err)
	}
	if overview.Craft != CraftPerChatMessage {
		t.Fatalf("craft = %d, want %d — balances must still render", overview.Craft, CraftPerChatMessage)
	}
	if len(overview.Farms) != 0 {
		t.Fatalf("farms = %+v, want none", overview.Farms)
	}
}

// Energy reports today's tokens across every provider, exactly as the cost
// tracker has them — the Usage page and this gauge read the same source, so the
// two can never disagree (FR25).
func TestEnergyReportsTodaysTokensFromTheTracker(t *testing.T) {
	service, _, _ := newService(t)
	tracker := &fakeEnergy{}
	service.SetEnergySource(tracker)
	service.SetSettingsSource(&fakeSettings{dailyEnergy: 500_000})

	tracker.tokens = 0
	overview, err := service.Overview(context.Background())
	if err != nil {
		t.Fatalf("overview: %v", err)
	}
	if overview.Energy.UsedToday != 0 {
		t.Fatalf("used today = %d before any run, want 0", overview.Energy.UsedToday)
	}

	// A task run lands in the tracker; the next read reflects it.
	tracker.tokens = 1020
	overview, err = service.Overview(context.Background())
	if err != nil {
		t.Fatalf("overview: %v", err)
	}
	if overview.Energy.UsedToday != 1020 {
		t.Fatalf("used today = %d after a run, want 1020", overview.Energy.UsedToday)
	}
	if overview.Energy.DailyFigure != 500_000 {
		t.Fatalf("daily figure = %d, want the configured 500000", overview.Energy.DailyFigure)
	}
}

// Exceeding the figure changes nothing about what the economy will do: it is a
// gauge, and no earning, pricing, or charging consults it (FR31).
func TestEnergyOverTheFigureStillEarnsAndPrices(t *testing.T) {
	ctx := context.Background()
	service, _, _ := newService(t)
	service.SetEnergySource(&fakeEnergy{tokens: 9_000_000})
	service.SetSettingsSource(&fakeSettings{dailyEnergy: 1_000_000})

	service.HandleEvent(messageSent("event-1", "still working"))
	if got := balancesOf(t, service).Craft; got != CraftPerChatMessage {
		t.Fatalf("craft = %d over the energy figure, want %d — earning is unaffected",
			got, CraftPerChatMessage)
	}

	quote, err := service.Quote(ctx, ScheduleChange{
		WorkspaceID: "ws1", Schedule: daily(), ScheduleEnabled: true,
	})
	if err != nil {
		t.Fatalf("quote: %v", err)
	}
	if quote.Action != ActionBuild {
		t.Fatalf("action = %q over the energy figure, want build — pricing is unaffected",
			quote.Action)
	}
}

// The default figure comes from tuning.go, not from a second copy in config.
func TestEnergyFallsBackToTheTunedDefault(t *testing.T) {
	service, _, _ := newService(t)
	// A settings source that reports zero, the way config does for "never set".
	service.SetSettingsSource(SettingsFunc{DailyEnergyTokens: func() int64 { return 0 }})

	overview, err := service.Overview(context.Background())
	if err != nil {
		t.Fatalf("overview: %v", err)
	}
	if overview.Energy.DailyFigure != DefaultDailyEnergyTokens {
		t.Fatalf("daily figure = %d, want the tuned default %d",
			overview.Energy.DailyFigure, DefaultDailyEnergyTokens)
	}
}

// ---------------------------------------------------------------------------
// Starter quests (Group 7)
// ---------------------------------------------------------------------------

func TestFinishingAStarterQuestEarnsCraft(t *testing.T) {
	ctx := context.Background()
	service, _, _ := newService(t)

	awarded, ok := service.AwardQuestCraft(ctx, "pa-meet-assistant")
	if !ok || awarded != CraftPerStarterQuest {
		t.Fatalf("awarded %d ok=%v, want %d and true", awarded, ok, CraftPerStarterQuest)
	}
	if got := balancesOf(t, service).Craft; got != CraftPerStarterQuest {
		t.Fatalf("craft = %d, want %d", got, CraftPerStarterQuest)
	}
}

// A quest can only be finished once, so the second call pays nothing and
// reports that it paid nothing — a caller must not be able to toast a phantom
// reward.
func TestAStarterQuestPaysOnlyOnce(t *testing.T) {
	ctx := context.Background()
	service, _, _ := newService(t)

	if _, ok := service.AwardQuestCraft(ctx, "pa-show-folder"); !ok {
		t.Fatal("first award did not pay")
	}
	awarded, ok := service.AwardQuestCraft(ctx, "pa-show-folder")
	if ok || awarded != 0 {
		t.Fatalf("second award = %d ok=%v, want 0 and false", awarded, ok)
	}
	if got := balancesOf(t, service).Craft; got != CraftPerStarterQuest {
		t.Fatalf("craft = %d after paying twice, want %d", got, CraftPerStarterQuest)
	}
}

// Only a quest in the Quests list pays: a first or a milestone. The retired
// early objectives still record what the user did, but mint nothing.
func TestOnlyQuestsInTheListPay(t *testing.T) {
	ctx := context.Background()
	service, _, _ := newService(t)

	for _, questID := range []string{"t1-first-message", "t2-run-task", "t2-create-note", "", "made-up"} {
		awarded, ok := service.AwardQuestCraft(ctx, questID)
		if ok || awarded != 0 {
			t.Fatalf("quest %q awarded %d, want nothing", questID, awarded)
		}
	}
	if got := balancesOf(t, service).Craft; got != 0 {
		t.Fatalf("craft = %d, want 0", got)
	}
}

// The whole reason this exists: a new install must be able to reach its first
// Farm inside one sitting. Onboarding alone has to cover the build price, or
// the wall the rewards were added to remove is still there.
func TestStarterQuestsCoverAFirstFarm(t *testing.T) {
	if StarterQuestTotal() < FarmBuildCost {
		t.Fatalf("starter quests pay %d in total but a Farm costs %d — a new user "+
			"still cannot reach the loop from onboarding alone",
			StarterQuestTotal(), FarmBuildCost)
	}
}

// The exact onboarding payout is pinned so a change to it is always a decision.
//
// Folder-first simplification retires the built-in quests from presentation
// and payout. quests-one-list makes every first in the Quests list pay (D9):
// five at 7 Craft and six at 3 total 53, enough for a first Farm.
func TestStarterQuestTotalIsPinned(t *testing.T) {
	const want int64 = 53
	if got := StarterQuestTotal(); got != want {
		t.Fatalf("starter quests pay %d in total, pinned at %d; if this change is "+
			"deliberate, update the pin and say why here", got, want)
	}
}

// Every id in the reward table must be a quest that actually exists, or the
// reward is dead weight nobody can earn. The ids are checked against
// internal/progression in that package's own test, which also checks their
// tier, because it can import both.
//
// The `pa-` prefix is the personal-assistant cohort's starter missions, which
// are Tier 1 in that graph (tasks/prd-starter-missions.md).
func TestStarterQuestIdsAreTierOneAndTwo(t *testing.T) {
	for questID := range starterQuests {
		if !strings.HasPrefix(questID, "t1-") && !strings.HasPrefix(questID, "t2-") &&
			!strings.HasPrefix(questID, "pa-") {
			t.Fatalf("quest %q pays Craft but is not a Tier 1 or 2 quest; later tiers "+
				"are past the cold start and should not pay", questID)
		}
	}
}

func TestQuestRewardLookupIsTheOneSourceOfTheAmount(t *testing.T) {
	amount, ok := StarterQuestCraft("pa-meet-assistant")
	if !ok || amount != CraftPerStarterQuest {
		t.Fatalf("StarterQuestCraft = %d, %v; want %d, true", amount, ok, CraftPerStarterQuest)
	}
	if _, ok := StarterQuestCraft("t4-enable-skill"); ok {
		t.Fatal("a Tier 4 quest reported a reward")
	}
	// Whitespace is tolerated: ids arrive from a JSON payload.
	if _, ok := StarterQuestCraft("  pa-meet-assistant  "); !ok {
		t.Fatal("a padded quest id was not recognized")
	}
}

// ---------------------------------------------------------------------------
// Weekly quests (quests-this-week)
// ---------------------------------------------------------------------------

// A weekly quest pays once per week: never twice in one week, again in the
// next, and the Craft of an earlier week stays (FR30, FR33).
func TestAWeeklyQuestPaysOncePerWeek(t *testing.T) {
	ctx := context.Background()
	service, _, _ := newService(t)

	awarded, ok := service.AwardWeeklyQuestCraft(ctx, "week-finish-two-tickets", "2026-11-30")
	if !ok || awarded != CraftPerWeeklyQuest {
		t.Fatalf("first award = %d ok=%v, want %d", awarded, ok, CraftPerWeeklyQuest)
	}
	if awarded, ok := service.AwardWeeklyQuestCraft(ctx, "week-finish-two-tickets", "2026-11-30"); ok || awarded != 0 {
		t.Fatalf("second award in the same week = %d ok=%v, want nothing", awarded, ok)
	}
	if _, ok := service.AwardWeeklyQuestCraft(ctx, "week-finish-two-tickets", "2026-12-07"); !ok {
		t.Fatal("the next week did not pay")
	}
	if got := balancesOf(t, service).Craft; got != 2*CraftPerWeeklyQuest {
		t.Fatalf("craft = %d, want %d", got, 2*CraftPerWeeklyQuest)
	}
}

// Only a weekly quest is paid by the week, and never without a week. A first
// paid this way would pay again every week.
func TestOnlyWeeklyQuestsPayByTheWeek(t *testing.T) {
	ctx := context.Background()
	service, _, _ := newService(t)
	for _, tc := range []struct{ quest, week string }{
		{"pa-meet-assistant", "2026-11-30"},
		{"made-up", "2026-11-30"},
		{"week-finish-two-tickets", "  "},
	} {
		if awarded, ok := service.AwardWeeklyQuestCraft(ctx, tc.quest, tc.week); ok || awarded != 0 {
			t.Fatalf("%+v paid %d", tc, awarded)
		}
	}
	if _, ok := service.AwardQuestCraft(ctx, "week-finish-two-tickets"); ok {
		t.Fatal("a weekly quest was paid once for ever")
	}
	if got := balancesOf(t, service).Craft; got != 0 {
		t.Fatalf("craft = %d, want 0", got)
	}
	var nilService *Service
	if _, ok := nilService.AwardWeeklyQuestCraft(ctx, "week-finish-two-tickets", "2026-11-30"); ok {
		t.Fatal("a nil service paid")
	}
}

// What the list shows is what is paid: a first's amount once, a weekly
// quest's once a week, nothing for anything else.
func TestQuestCraftCoversBothKinds(t *testing.T) {
	if amount, ok := QuestCraft("pa-meet-assistant"); !ok || amount != CraftPerStarterQuest {
		t.Fatalf("a first shows %d, %v", amount, ok)
	}
	if amount, ok := QuestCraft(" week-finish-two-tickets "); !ok || amount != CraftPerWeeklyQuest {
		t.Fatalf("a weekly quest shows %d, %v", amount, ok)
	}
	if _, ok := QuestCraft("t1-first-message"); ok {
		t.Fatal("a retired quest shows a reward")
	}
	for questID := range weeklyQuests {
		if _, starter := starterQuests[questID]; starter {
			t.Fatalf("%s is both a first and a weekly quest", questID)
		}
	}
}

// ---------------------------------------------------------------------------
// Milestones (quests-milestones)
// ---------------------------------------------------------------------------

// A milestone pays once for ever, under its own reason, and says what it paid
// for its "Earned +N" (D13, D14).
func TestAMilestonePaysOnceAndSaysWhatItPaid(t *testing.T) {
	ctx := context.Background()
	store := newLedger(t)
	service := NewService(store, &fakeTasks{}, nil, nil)

	if paid, read := service.QuestCraftPaid(ctx, "ms-finish-ten-tickets"); !read || paid != 0 {
		t.Fatalf("before it is reached: paid %d read %v, want 0 and read", paid, read)
	}
	awarded, ok := service.AwardQuestCraft(ctx, "ms-finish-ten-tickets")
	if !ok || awarded != CraftPerCountedMilestone {
		t.Fatalf("awarded %d ok=%v, want %d", awarded, ok, CraftPerCountedMilestone)
	}
	if awarded, ok := service.AwardQuestCraft(ctx, "ms-finish-ten-tickets"); ok || awarded != 0 {
		t.Fatalf("second award = %d ok=%v, want nothing", awarded, ok)
	}
	if got := balancesOf(t, service).Craft; got != CraftPerCountedMilestone {
		t.Fatalf("craft = %d, want %d", got, CraftPerCountedMilestone)
	}
	if paid, read := service.QuestCraftPaid(ctx, " ms-finish-ten-tickets "); !read || paid != CraftPerCountedMilestone {
		t.Fatalf("after it paid: %d read %v", paid, read)
	}
	if has, err := store.HasReason(ctx, ReasonMilestone); err != nil || !has {
		t.Fatalf("the payment's reason is not %q: %v %v", ReasonMilestone, has, err)
	}
	var nilService *Service
	if _, read := nilService.QuestCraftPaid(ctx, "ms-finish-ten-tickets"); read {
		t.Fatal("a nil service read the ledger")
	}
}

// What the list shows for a milestone is what reaching it pays, and no quest
// is both a milestone and another kind.
func TestQuestCraftCoversMilestones(t *testing.T) {
	if amount, ok := QuestCraft("ms-finish-ten-tickets"); !ok || amount != CraftPerCountedMilestone {
		t.Fatalf("the counted milestone shows %d, %v", amount, ok)
	}
	if amount, ok := QuestCraft("t3-second-agent"); !ok || amount != CraftPerMilestone {
		t.Fatalf("a recorded milestone shows %d, %v", amount, ok)
	}
	for questID := range milestones {
		if _, starter := starterQuests[questID]; starter {
			t.Fatalf("%s is both a first and a milestone", questID)
		}
		if _, weekly := weeklyQuests[questID]; weekly {
			t.Fatalf("%s is both a weekly quest and a milestone", questID)
		}
	}
}

// The milestones' payout is pinned so a change to it is always a decision (D13:
// ten recorded actions at 5 Craft and Finish 10 tickets at 10, 60 in all).
func TestMilestoneTotalIsPinned(t *testing.T) {
	const want int64 = 60
	if got := MilestoneTotal(); got != want {
		t.Fatalf("milestones pay %d in all, pinned at %d", got, want)
	}
}

// The weekly payout is pinned so a change to it is always a decision (D11: 5
// Craft each, at most 15 a week once all three ship).
func TestWeeklyQuestTotalIsPinned(t *testing.T) {
	const want int64 = 15
	if got := WeeklyQuestTotal(); got != want {
		t.Fatalf("weekly quests pay %d a week, pinned at %d", got, want)
	}
}

// Opening a Farm's result that collects new runs is a review of its results;
// opening it again, with nothing new, is not (quests-this-week FR33, FR37).
func TestOnlyANewCollectionIsAFarmReview(t *testing.T) {
	ctx := context.Background()
	service, _, tasks := newService(t)
	tasks.farms = []FarmTask{{WorkspaceID: "ws1", TaskID: "task-1", Name: "Inbox triage",
		Schedule:        &workspace.ScheduleConfig{Type: workspace.ScheduleDaily, TimeOfDay: "09:00"},
		ScheduleEnabled: true}}
	var reviews []string
	service.SetOnHarvestBanked(func(workspaceID, taskID string, banked int) {
		reviews = append(reviews, workspaceID+"/"+taskID)
		if banked != 2 {
			t.Errorf("banked = %d, want 2", banked)
		}
	})

	if _, err := service.BankPendingForTask(ctx, "ws1", "task-1"); err != nil {
		t.Fatal(err)
	}
	if len(reviews) != 0 {
		t.Fatalf("a Farm with nothing new to open was a review: %v", reviews)
	}
	service.HandleEvent(taskCompleted("run-1", true))
	service.HandleEvent(taskCompleted("run-2", true))
	farms, err := service.Farms(ctx)
	if err != nil || len(farms) != 1 || farms[0].PendingHarvest != 2 {
		t.Fatalf("farms = %+v, %v; want one Farm with two runs to open", farms, err)
	}
	for range 2 {
		if _, err := service.BankPendingForTask(ctx, "ws1", "task-1"); err != nil {
			t.Fatal(err)
		}
	}
	if len(reviews) != 1 || reviews[0] != "ws1/task-1" {
		t.Fatalf("reviews = %v, want the one collection", reviews)
	}
	var off *Service
	off.SetOnHarvestBanked(func(string, string, int) {})
	if _, err := off.Farms(ctx); err == nil {
		t.Fatal("a nil service listed Farms")
	}
}

// One rule decides a hand-run ticket, for its Craft and for Finish two
// tickets: a finished task whose run was not a Farm's.
func TestHandRunTicketIsTheEconomysRule(t *testing.T) {
	if taskID, ok := HandRunTicket(taskCompleted("run-1", false)); !ok || taskID != "task-1" {
		t.Fatalf("a hand-run completion = %q, %v", taskID, ok)
	}
	if _, ok := HandRunTicket(taskCompleted("run-1", true)); ok {
		t.Fatal("a Farm's run counted as hand-run")
	}
	failed := taskCompleted("run-1", false)
	failed.Type = workspace.EventTaskFailed
	if _, ok := HandRunTicket(failed); ok {
		t.Fatal("a failed run counted")
	}
	noID := taskCompleted("run-1", false)
	delete(noID.Data, "task_id")
	if _, ok := HandRunTicket(noID); ok {
		t.Fatal("a completion with no task counted")
	}
}

// A nil service is the "economy switched off" state at every call site.
func TestNilServiceDoesNothing(t *testing.T) {
	var service *Service

	if service.Available() {
		t.Fatal("a nil service reports itself available")
	}
	if service.CreativeMode() {
		t.Fatal("a nil service reports creative mode")
	}
	service.HandleEvent(messageSent("event-1", "abc")) // must not panic
	if _, err := service.Overview(context.Background()); err == nil {
		t.Fatal("a nil service returned an overview")
	}
}

// RunKey is the one rule parcels and the economy share, so a hand-run task's
// Craft can be found again from its parcel (task-run-show FR35, FR39).
func TestRunKeyPrefersTheRunIDAndFallsBackToTheTimestamp(t *testing.T) {
	now := time.Date(2026, time.September, 16, 12, 0, 0, 0, time.UTC)
	if got := RunKey(taskCompleted("run-7", false), now); got != "run-7" {
		t.Fatalf("RunKey with a run id = %q, want run-7", got)
	}
	if got := RunKey(taskCompleted("", false), now); got != "2026-09-09T10:00:00Z" {
		t.Fatalf("RunKey without a run id = %q, want the event timestamp", got)
	}
	untimed := taskCompleted("", false)
	untimed.Timestamp = time.Time{}
	if got := RunKey(untimed, now); got != "2026-09-16T12:00:00Z" {
		t.Fatalf("RunKey with no timestamp = %q, want now", got)
	}
}

func TestRunCraftFindsWhatAHandRunTaskWasPaid(t *testing.T) {
	service, _, _ := newService(t)
	ctx := context.Background()

	service.HandleEvent(taskCompleted("run-1", false))
	amount, found, err := service.RunCraft(ctx, "task-1", "run-1")
	if err != nil || !found || amount != CraftPerManualTask {
		t.Fatalf("RunCraft = %d, %v, %v; want %d found", amount, found, err, CraftPerManualTask)
	}

	service.HandleEvent(taskCompleted("farm-run", true))
	if amount, found, err := service.RunCraft(ctx, "task-1", "farm-run"); err != nil || found || amount != 0 {
		t.Fatalf("RunCraft for a Farm run = %d, %v, %v; want nothing", amount, found, err)
	}

	var unwired *Service
	if _, _, err := unwired.RunCraft(ctx, "task-1", "run-1"); err == nil {
		t.Fatal("an unwired economy answered RunCraft")
	}
}
