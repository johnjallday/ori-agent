package progression

import (
	"testing"
	"time"
	_ "time/tzdata" // the daylight-saving cases need real zones on any machine
)

// weekClock is a movable clock for the weekly tests.
type weekClock struct{ at time.Time }

func (c *weekClock) now() time.Time { return c.at }

func mustZone(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(name)
	if err != nil {
		t.Fatalf("load %s: %v", name, err)
	}
	return loc
}

// earnedWeek is one call of the weekly-earned callback.
type earnedWeek struct{ quest, week string }

// weeklyEngine is the personal-assistant graph with a ticket workspace, so
// Finish two tickets applies, on a movable clock that records each payment call.
func weeklyEngine(t *testing.T, store *fakeStore, clock *weekClock) (*Engine, *[]earnedWeek) {
	t.Helper()
	var calls []earnedWeek
	engine := New(store,
		WithGraph(PersonalAssistantGraph()),
		WithClock(clock.now),
		WithMissionContext(func() MissionContext { return MissionContext{CanRunTickets: true} }),
		WithRewards(func(id string) (int64, bool) {
			if id == FinishTwoTicketsQuestID {
				return 5, true
			}
			return 0, false
		}),
		WithOnWeeklyEarned(func(q Quest, w Week) { calls = append(calls, earnedWeek{q.ID, w.Key}) }),
	)
	return engine, &calls
}

func weeklyView(t *testing.T, e *Engine, id string) *QuestView {
	t.Helper()
	for _, q := range e.Status().Missions {
		if q.ID == id {
			q := q
			return &q
		}
	}
	return nil
}

func TestWeekOf_StartsOnMondayAtMidnightLocal(t *testing.T) {
	loc := mustZone(t, "Europe/Berlin")
	cases := []struct {
		at   time.Time
		want string
	}{
		{time.Date(2026, 11, 30, 0, 0, 0, 0, loc), "2026-11-30"},      // Monday 00:00 starts a week
		{time.Date(2026, 11, 29, 23, 59, 59, 999, loc), "2026-11-23"}, // Sunday night is the week before
		{time.Date(2026, 12, 6, 23, 59, 59, 0, loc), "2026-11-30"},    // the last moment of the week
		{time.Date(2026, 12, 5, 12, 0, 0, 0, loc), "2026-11-30"},      // a Saturday
		{time.Date(2027, 1, 2, 9, 0, 0, 0, loc), "2026-12-28"},        // across a year end
		{time.Date(2026, 11, 30, 0, 30, 0, 0, time.FixedZone("x", -11*3600)), "2026-11-30"},
	}
	for _, tc := range cases {
		week := WeekOf(tc.at)
		if week.Key != tc.want {
			t.Errorf("WeekOf(%s).Key = %s, want %s", tc.at, week.Key, tc.want)
		}
		if tc.at.Before(week.Start) || !tc.at.Before(week.End) {
			t.Errorf("WeekOf(%s) = [%s, %s), which does not hold it", tc.at, week.Start, week.End)
		}
		if week.Start.Weekday() != time.Monday || week.Start.Hour() != 0 {
			t.Errorf("WeekOf(%s).Start = %s, want a Monday at 00:00", tc.at, week.Start)
		}
	}
}

// A week that holds a daylight-saving change is 167 or 169 hours long, and
// still runs from one Monday 00:00 to the next (PRD section 7).
func TestWeekOf_HoldsAcrossDaylightSaving(t *testing.T) {
	ny := mustZone(t, "America/New_York")
	// Clocks went forward on Sunday 2026-03-08 and back on Sunday 2026-11-01.
	spring := WeekOf(time.Date(2026, 3, 8, 12, 0, 0, 0, ny))
	if spring.Key != "2026-03-02" || spring.End.Sub(spring.Start) != 167*time.Hour {
		t.Fatalf("spring week = %s, %s long; want 2026-03-02, 167h", spring.Key, spring.End.Sub(spring.Start))
	}
	if next := WeekOf(spring.End); next.Key != "2026-03-09" || next.Start.Hour() != 0 {
		t.Fatalf("the week after spring forward = %s starting %s", next.Key, next.Start)
	}
	autumn := WeekOf(time.Date(2026, 11, 1, 1, 30, 0, 0, ny))
	if autumn.Key != "2026-10-26" || autumn.End.Sub(autumn.Start) != 169*time.Hour {
		t.Fatalf("autumn week = %s, %s long; want 2026-10-26, 169h", autumn.Key, autumn.End.Sub(autumn.Start))
	}

	// Where the clock jumps at midnight itself, that day's 00:00 does not exist.
	// The key comes from the calendar date, so the day still falls in its week,
	// and the week after it starts on Monday.
	havana := mustZone(t, "America/Havana")
	// Cuba goes from 00:00 straight to 01:00 on Sunday 2026-03-08.
	sunday := WeekOf(time.Date(2026, 3, 8, 1, 0, 0, 0, havana))
	if sunday.Key != "2026-03-02" || WeekOf(sunday.End).Key != "2026-03-09" {
		t.Fatalf("the Sunday of a midnight jump fell in week %s, next %s", sunday.Key, WeekOf(sunday.End).Key)
	}
}

func TestWeeklyQuest_CountsTwoDifferentTicketsAndPaysForTheWeek(t *testing.T) {
	clock := &weekClock{at: time.Date(2026, 12, 2, 10, 0, 0, 0, time.Local)} // a Wednesday
	engine, calls := weeklyEngine(t, &fakeStore{}, clock)

	view := weeklyView(t, engine, FinishTwoTicketsQuestID)
	if view == nil || view.Section != SectionThisWeek || view.Status != StatusAvailable ||
		view.Progress != 0 || view.Target != 2 || view.RewardCraft != 5 {
		t.Fatalf("an untouched weekly quest = %+v", view)
	}

	if !engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-a") {
		t.Fatal("the first ticket was not recorded")
	}
	// The same ticket finished again this week counts once (FR33).
	if engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-a") {
		t.Fatal("the same ticket counted twice")
	}
	if view := weeklyView(t, engine, FinishTwoTicketsQuestID); view.Progress != 1 || view.Status != StatusAvailable {
		t.Fatalf("after one ticket: %+v", view)
	}
	if len(*calls) != 0 {
		t.Fatalf("paid before the target: %v", *calls)
	}

	clock.at = clock.at.Add(time.Hour)
	engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-b")
	view = weeklyView(t, engine, FinishTwoTicketsQuestID)
	if view.Status != StatusCompleted || view.Progress != 2 || view.CompletedAt == nil || !view.CompletedAt.Equal(clock.at) {
		t.Fatalf("after two tickets: %+v", view)
	}
	if want := []earnedWeek{{FinishTwoTicketsQuestID, "2026-11-30"}}; len(*calls) != 1 || (*calls)[0] != want[0] {
		t.Fatalf("payment calls = %v, want %v", *calls, want)
	}

	// A third ticket asks again for the same week, which pays nothing more
	// (the economy pays once per quest and week); progress stays at the target.
	engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-c")
	if view := weeklyView(t, engine, FinishTwoTicketsQuestID); view.Progress != 2 {
		t.Fatalf("progress ran past the target: %+v", view)
	}
	for _, call := range *calls {
		if call.week != "2026-11-30" {
			t.Fatalf("a call named another week: %v", *calls)
		}
	}

	status := engine.Status()
	if status.Week == nil || status.Week.Key != "2026-11-30" || status.Week.Earned != 1 || status.Week.Total != 1 {
		t.Fatalf("week view = %+v", status.Week)
	}
	if !status.Week.ResetsAt.Equal(time.Date(2026, 12, 7, 0, 0, 0, 0, time.Local)) {
		t.Fatalf("resets at %s, want next Monday 00:00", status.Week.ResetsAt)
	}
}

// The week is read from the clock when the list is read (FR36): the turn of the
// week reopens the quest with nothing granted or removed, whether Ori was
// running across Monday or off.
func TestWeeklyQuest_OpensAgainWhenTheWeekTurns(t *testing.T) {
	clock := &weekClock{at: time.Date(2026, 12, 6, 23, 0, 0, 0, time.Local)} // Sunday night
	store := &fakeStore{}
	engine, calls := weeklyEngine(t, store, clock)
	engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-a")
	engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-b")
	if weeklyView(t, engine, FinishTwoTicketsQuestID).Status != StatusCompleted {
		t.Fatal("not earned on Sunday")
	}

	// The week turns while Ori runs.
	clock.at = time.Date(2026, 12, 7, 0, 0, 0, 0, time.Local)
	view := weeklyView(t, engine, FinishTwoTicketsQuestID)
	if view.Status != StatusAvailable || view.Progress != 0 || view.CompletedAt != nil {
		t.Fatalf("Monday 00:00 did not reopen the quest: %+v", view)
	}

	// The same ticket counts again in the new week, once.
	if !engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-a") {
		t.Fatal("a ticket from last week did not count this week")
	}

	// Ori off across the next Monday: a new engine on the same state, two weeks on.
	clock.at = time.Date(2026, 12, 21, 9, 0, 0, 0, time.Local)
	restarted, _ := weeklyEngine(t, store, clock)
	if view := weeklyView(t, restarted, FinishTwoTicketsQuestID); view.Progress != 0 || view.Status != StatusAvailable {
		t.Fatalf("after a restart two weeks later: %+v", view)
	}
	if len(*calls) != 1 || (*calls)[0].week != "2026-11-30" {
		t.Fatalf("payment calls = %v", *calls)
	}
}

// A restart keeps this week's acts and does not pay again on its own: the
// startup pass asks to pay what is earned, which the economy pays once.
func TestWeeklyQuest_SurvivesARestart(t *testing.T) {
	clock := &weekClock{at: time.Date(2026, 12, 2, 10, 0, 0, 0, time.Local)}
	store := &fakeStore{}
	engine, _ := weeklyEngine(t, store, clock)
	engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-a")

	restarted, calls := weeklyEngine(t, store, clock)
	if view := weeklyView(t, restarted, FinishTwoTicketsQuestID); view.Progress != 1 {
		t.Fatalf("a restart lost this week's ticket: %+v", view)
	}
	restarted.SettleWeekly()
	if len(*calls) != 0 {
		t.Fatalf("an unearned quest was paid at startup: %v", *calls)
	}
	if restarted.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-a") {
		t.Fatal("the ticket from before the restart counted again")
	}
	restarted.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-b")
	restarted.SettleWeekly()
	if len(*calls) != 2 || (*calls)[0] != (*calls)[1] {
		t.Fatalf("calls = %v, want the same quest and week from the act and the startup pass", *calls)
	}
}

// A clock moved back reads the week it now says: acts recorded "later" are not
// in it, and the week it lands in shows its own acts.
func TestWeeklyQuest_ClockMovedBack(t *testing.T) {
	clock := &weekClock{at: time.Date(2026, 12, 9, 10, 0, 0, 0, time.Local)}
	engine, calls := weeklyEngine(t, &fakeStore{}, clock)
	engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-a")
	engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-b")

	clock.at = time.Date(2026, 12, 2, 10, 0, 0, 0, time.Local) // a week back
	if view := weeklyView(t, engine, FinishTwoTicketsQuestID); view.Progress != 0 || view.Status != StatusAvailable {
		t.Fatalf("a week moved back shows a later week's acts: %+v", view)
	}
	// Back to the week that was earned: still earned, and nothing asked twice.
	clock.at = time.Date(2026, 12, 10, 10, 0, 0, 0, time.Local)
	if view := weeklyView(t, engine, FinishTwoTicketsQuestID); view.Status != StatusCompleted {
		t.Fatalf("returning to the earned week: %+v", view)
	}
	if len(*calls) != 1 {
		t.Fatalf("reading the list asked to pay: %v", *calls)
	}
}

// A weekly quest is not a first: it never enters the firsts' counts, their
// "All complete" or "Next up", and it cannot be completed or put off by ID.
func TestWeeklyQuest_StaysOutOfTheFirsts(t *testing.T) {
	clock := &weekClock{at: time.Date(2026, 12, 2, 10, 0, 0, 0, time.Local)}
	engine, _ := weeklyEngine(t, &fakeStore{}, clock)
	before := engine.Status()
	if before.TotalCount != 11 {
		t.Fatalf("firsts counted = %d, want eleven", before.TotalCount)
	}
	if before.NextQuest == nil || before.NextQuest.Section != SectionFirsts {
		t.Fatalf("next up = %+v, want a first", before.NextQuest)
	}
	// The weekly quest follows the firsts; only the milestones come after it.
	var lastBeforeMilestones QuestView
	for _, m := range before.Missions {
		if m.Section != SectionMilestones {
			lastBeforeMilestones = m
		}
	}
	if lastBeforeMilestones.ID != FinishTwoTicketsQuestID {
		t.Fatalf("the weekly quest is not after the firsts: last before the milestones is %s", lastBeforeMilestones.ID)
	}

	engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-a")
	engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-b")
	after := engine.Status()
	if after.CompletedCount != 0 || after.AllComplete {
		t.Fatalf("an earned weekly quest counted as a first: %+v", after)
	}
	if engine.Complete(FinishTwoTicketsQuestID) {
		t.Fatal("Complete marked a weekly quest done for ever")
	}
	if engine.HasCompleted(FinishTwoTicketsQuestID) {
		t.Fatal("a weekly quest entered CompletedQuests")
	}
	if err := engine.Skip(FinishTwoTicketsQuestID); err == nil {
		t.Fatal("a weekly quest was put off")
	}
	if engine.RecordWeeklyAct(MeetAssistantQuestID, "x") || engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "  ") {
		t.Fatal("an act was recorded for a first, or with no reference")
	}
}

// FR38: a weekly quest is shown only to someone who can do it, and the section
// is absent when none applies. One already earned this week stays shown.
func TestWeeklyQuest_ShownOnlyWhereItApplies(t *testing.T) {
	clock := &weekClock{at: time.Date(2026, 12, 2, 10, 0, 0, 0, time.Local)}
	canRun := false
	engine := New(&fakeStore{},
		WithGraph(PersonalAssistantGraph()),
		WithClock(clock.now),
		WithMissionContext(func() MissionContext { return MissionContext{CanRunTickets: canRun} }),
	)
	status := engine.Status()
	if status.Week != nil || weeklyView(t, engine, FinishTwoTicketsQuestID) != nil {
		t.Fatalf("a weekly quest showed with nowhere to run a ticket: %+v", status.Week)
	}

	canRun = true
	engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-a")
	engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-b")
	canRun = false
	if view := weeklyView(t, engine, FinishTwoTicketsQuestID); view == nil || view.Status != StatusCompleted {
		t.Fatalf("an earned weekly quest was hidden: %+v", view)
	}
	clock.at = clock.at.AddDate(0, 0, 7)
	if weeklyView(t, engine, FinishTwoTicketsQuestID) != nil {
		t.Fatal("next week the quest showed though it cannot apply")
	}
}

// The three weekly quests (D11): each shown only to someone who can do it, in
// the mockup's order, with its own target and link (FR37, FR38).
func TestWeeklyQuests_TheThreeAndWhoTheyApplyTo(t *testing.T) {
	clock := &weekClock{at: time.Date(2026, 12, 2, 10, 0, 0, 0, time.Local)}
	mission := MissionContext{}
	engine := New(&fakeStore{},
		WithGraph(PersonalAssistantGraph()),
		WithClock(clock.now),
		WithMissionContext(func() MissionContext { return mission }),
	)
	weeklyIDs := func() []string {
		var ids []string
		for _, q := range engine.Status().Missions {
			if q.Section == SectionThisWeek {
				ids = append(ids, q.ID)
			}
		}
		return ids
	}
	if ids := weeklyIDs(); len(ids) != 0 || engine.Status().Week != nil {
		t.Fatalf("no HQ, no workspace, no Farm: weekly quests %v", ids)
	}

	// An HQ: only the brief quest, linked to the Daily Brief station.
	mission.DailyBriefURL = "/workspaces/hq?station=daily-brief"
	if ids := weeklyIDs(); len(ids) != 1 || ids[0] != ReadThreeBriefsQuestID {
		t.Fatalf("with an HQ: %v", ids)
	}
	briefs := weeklyView(t, engine, ReadThreeBriefsQuestID)
	if briefs.Target != 3 || briefs.ActionURL != mission.DailyBriefURL || briefs.Title != "Read three Daily Briefs" {
		t.Fatalf("brief quest = %+v", briefs)
	}

	// A Farm with nothing new to open: the quest shows, with nothing to press.
	mission.HasFarm, mission.CanRunTickets = true, true
	if ids := weeklyIDs(); len(ids) != 3 || ids[0] != ReadThreeBriefsQuestID || ids[1] != FinishTwoTicketsQuestID || ids[2] != ReviewFarmResultsQuestID {
		t.Fatalf("everything applies: %v", ids)
	}
	farm := weeklyView(t, engine, ReviewFarmResultsQuestID)
	if farm.Target != 1 || farm.ActionURL != "" {
		t.Fatalf("a Farm with nothing new = %+v", farm)
	}
	mission.FarmResultURL = "/workspaces/news?result=1&task=t1"
	if farm := weeklyView(t, engine, ReviewFarmResultsQuestID); farm.ActionURL != mission.FarmResultURL {
		t.Fatalf("a Farm with new results links %q", farm.ActionURL)
	}
	if week := engine.Status().Week; week == nil || week.Total != 3 || week.Earned != 0 {
		t.Fatalf("week = %+v", week)
	}

	// One review finishes the Farm quest; three different briefs the brief one.
	engine.RecordWeeklyAct(ReviewFarmResultsQuestID, "t1@1")
	for _, day := range []string{"hq/2026-11-30", "hq/2026-12-01", "hq/2026-12-01", "hq/2026-12-02"} {
		engine.RecordWeeklyAct(ReadThreeBriefsQuestID, day)
	}
	if farm := weeklyView(t, engine, ReviewFarmResultsQuestID); farm.Status != StatusCompleted || farm.Progress != 1 {
		t.Fatalf("a reviewed Farm = %+v", farm)
	}
	if briefs := weeklyView(t, engine, ReadThreeBriefsQuestID); briefs.Status != StatusCompleted || briefs.Progress != 3 {
		t.Fatalf("three different briefs = %+v", briefs)
	}
	if week := engine.Status().Week; week.Earned != 2 || week.Total != 3 {
		t.Fatalf("week = %+v", week)
	}
}

// Reset Getting Started reopens the firsts but keeps this week's acts: the
// Craft paid for the week is kept, so a reopened row could never pay again.
func TestWeeklyQuest_ResetKeepsTheWeek(t *testing.T) {
	clock := &weekClock{at: time.Date(2026, 12, 2, 10, 0, 0, 0, time.Local)}
	engine, _ := weeklyEngine(t, &fakeStore{}, clock)
	engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-a")
	engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-b")
	if err := engine.Reset(); err != nil {
		t.Fatalf("reset: %v", err)
	}
	if view := weeklyView(t, engine, FinishTwoTicketsQuestID); view.Status != StatusCompleted {
		t.Fatalf("reset reopened this week's quest: %+v", view)
	}
}

// Nothing is paid for an act that was not saved, as with a first.
func TestWeeklyQuest_UnsavedActPaysNothing(t *testing.T) {
	clock := &weekClock{at: time.Date(2026, 12, 2, 10, 0, 0, 0, time.Local)}
	store := &fakeStore{}
	engine, calls := weeklyEngine(t, store, clock)
	engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-a")
	store.failNext = 1
	if engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "task-b") {
		t.Fatal("an act that was not saved reported success")
	}
	if len(*calls) != 0 {
		t.Fatalf("paid for an unsaved act: %v", *calls)
	}
	// The next save carries it, and the startup pass pays it.
	engine.SettleWeekly()
	if len(*calls) != 1 {
		t.Fatalf("calls = %v after the startup pass", *calls)
	}
}

// Old weeks are pruned from the saved state; the current week never is.
func TestWeeklyQuest_PrunesOldWeeks(t *testing.T) {
	clock := &weekClock{at: time.Date(2026, 9, 2, 10, 0, 0, 0, time.Local)}
	store := &fakeStore{}
	engine, _ := weeklyEngine(t, store, clock)
	engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "old")
	clock.at = time.Date(2026, 12, 2, 10, 0, 0, 0, time.Local)
	engine.RecordWeeklyAct(FinishTwoTicketsQuestID, "new")
	var keys []string
	for key := range store.state.WeeklyActs {
		keys = append(keys, key)
	}
	if want := weeklyActKey(FinishTwoTicketsQuestID, "2026-11-30", "new"); len(keys) != 1 || keys[0] != want {
		t.Fatalf("saved acts = %v, want only %s", keys, want)
	}
}
