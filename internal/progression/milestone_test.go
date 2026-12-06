package progression

import (
	"strings"
	"testing"
	"time"

	ws "github.com/johnjallday/ori-agent/internal/workspace"
)

// milestoneEngine is the personal-assistant graph with the finished-ticket count
// read from *tickets (known unless *unknown), recording each live completion.
func milestoneEngine(t *testing.T, store *fakeStore, tickets *int, unknown *bool, earned map[string]int64) (*Engine, *[]string) {
	t.Helper()
	var completed []string
	engine := New(store,
		WithGraph(PersonalAssistantGraph()),
		WithMissionContext(func() MissionContext {
			return MissionContext{FinishedTickets: *tickets, FinishedTicketsKnown: !*unknown, MilestoneEarned: earned}
		}),
		WithRewards(func(id string) (int64, bool) {
			if id == FinishTenTicketsQuestID {
				return 10, true
			}
			return 0, false
		}),
		WithOnComplete(func(q Quest) { completed = append(completed, q.ID) }),
	)
	return engine, &completed
}

func milestoneRow(t *testing.T, status Status, id string) QuestView {
	t.Helper()
	for _, q := range status.Missions {
		if q.ID == id {
			return q
		}
	}
	t.Fatalf("%s is not in the list", id)
	return QuestView{}
}

// Finish 10 tickets counts up from what is recorded, is reached at ten and paid
// once, and stays reached when the count later drops (quests-milestones FR40,
// FR41, PRD success metric for PR 3).
func TestFinishTenTickets_CountsUpReachesOnceAndStays(t *testing.T) {
	store := &fakeStore{}
	tickets, unknown := 0, false
	engine, completed := milestoneEngine(t, store, &tickets, &unknown, nil)

	row := milestoneRow(t, engine.Status(), FinishTenTicketsQuestID)
	if row.Section != SectionMilestones || row.Status != StatusAvailable || row.Progress != 0 ||
		row.Target != 10 || row.RewardCraft != 10 || row.Locked || row.Optional {
		t.Fatalf("at zero: %+v", row)
	}

	tickets = 9
	if engine.ReachMilestone(FinishTenTicketsQuestID, 9) {
		t.Fatal("nine tickets reached the milestone")
	}
	if row := milestoneRow(t, engine.Status(), FinishTenTicketsQuestID); row.Progress != 9 || row.Status != StatusAvailable {
		t.Fatalf("at nine: %+v", row)
	}

	tickets = 10
	if !engine.ReachMilestone(FinishTenTicketsQuestID, 10) {
		t.Fatal("ten tickets did not reach the milestone")
	}
	if engine.ReachMilestone(FinishTenTicketsQuestID, 11) {
		t.Fatal("the milestone was reached twice")
	}
	if len(*completed) != 1 || (*completed)[0] != FinishTenTicketsQuestID {
		t.Fatalf("live completions = %v, want the milestone once", *completed)
	}

	// The count drops, or cannot be read at all: reached stays reached, 10 of 10.
	tickets, unknown = 2, true
	row = milestoneRow(t, engine.Status(), FinishTenTicketsQuestID)
	if row.Status != StatusCompleted || row.Progress != 10 || row.Target != 10 || row.CompletedAt == nil {
		t.Fatalf("after the count dropped: %+v", row)
	}
	// It is saved, so a restart reads it reached.
	again, _ := milestoneEngine(t, store, &tickets, &unknown, nil)
	if row := milestoneRow(t, again.Status(), FinishTenTicketsQuestID); row.Status != StatusCompleted {
		t.Fatalf("after a restart: %+v", row)
	}
}

// A count that cannot be read shows no count and no bar, and reaches nothing.
// More than ten before it is reached shows 10 of 10, never 12 of 10.
func TestFinishTenTickets_UnreadableCountShowsNoCount(t *testing.T) {
	tickets, unknown := 14, true
	engine, _ := milestoneEngine(t, &fakeStore{}, &tickets, &unknown, nil)
	row := milestoneRow(t, engine.Status(), FinishTenTicketsQuestID)
	if row.Target != 0 || row.Progress != 0 || row.Status != StatusAvailable || row.RewardCraft != 10 {
		t.Fatalf("with no count: %+v", row)
	}
	unknown = false
	if row := milestoneRow(t, engine.Status(), FinishTenTicketsQuestID); row.Progress != 10 || row.Target != 10 {
		t.Fatalf("with fourteen unreached: %+v", row)
	}
}

// A milestone is its own section: not a first, not counted with the firsts, not
// in a tier and never "Next up" (FR41, D12-style separation from PR 2).
func TestMilestones_StayOutOfTheFirsts(t *testing.T) {
	tickets, unknown := 0, false
	engine, _ := milestoneEngine(t, &fakeStore{}, &tickets, &unknown, nil)
	status := engine.Status()
	for _, tier := range status.Tiers {
		for _, q := range tier.Quests {
			if q.ID == FinishTenTicketsQuestID {
				t.Fatalf("the milestone is in tier %d", tier.Tier)
			}
		}
	}
	if status.NextQuest != nil && status.NextQuest.ID == FinishTenTicketsQuestID {
		t.Fatal("the milestone is Next up")
	}
	firsts := 0
	for _, q := range status.Missions {
		if q.Section == SectionFirsts {
			firsts++
		}
	}
	if status.TotalCount != firsts {
		t.Fatalf("total_count = %d, want the %d firsts alone", status.TotalCount, firsts)
	}
	// The milestones come last, after any weekly rows.
	last := status.Missions[len(status.Missions)-1]
	if last.Section != SectionMilestones {
		t.Fatalf("the list ends with %s (%s), want a milestone", last.ID, last.Section)
	}
	if err := engine.Skip(FinishTenTicketsQuestID); err != ErrQuestNotOptional {
		t.Fatalf("putting a milestone off = %v, want ErrQuestNotOptional", err)
	}
}

// An install already past ten when milestones ship is marked reached by the
// startup passes, silently: no completion callback, so nothing is paid (D14).
func TestFinishTenTickets_AlreadyPastTenIsReachedWithoutPay(t *testing.T) {
	scanner := ScannerFunc(func() Snapshot { return Snapshot{FinishedTickets: 23} })

	// A fresh install: the Backfill marks it.
	tickets, unknown := 23, false
	fresh, completed := milestoneEngine(t, &fakeStore{}, &tickets, &unknown, nil)
	if err := fresh.Backfill(scanner); err != nil {
		t.Fatal(err)
	}
	if !fresh.HasCompleted(FinishTenTicketsQuestID) || len(*completed) != 0 {
		t.Fatalf("fresh install: reached=%v, live completions %v", fresh.HasCompleted(FinishTenTicketsQuestID), *completed)
	}

	// An install whose Backfill ran long ago: the one-time reconcile marks it.
	old := &fakeStore{}
	old.state.BackfilledAt = time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC)
	upgraded, completed := milestoneEngine(t, old, &tickets, &unknown, nil)
	marked, err := upgraded.ReconcileOnce("milestones-v1", scanner, upgraded.MilestoneIDs()...)
	if err != nil || marked != 1 || len(*completed) != 0 {
		t.Fatalf("reconcile marked %d (%v), live completions %v", marked, err, *completed)
	}
	if upgraded.ReachMilestone(FinishTenTicketsQuestID, 24) || len(*completed) != 0 {
		t.Fatal("a later count paid for the history")
	}
	row := milestoneRow(t, upgraded.Status(), FinishTenTicketsQuestID)
	if row.Status != StatusCompleted || row.EarnedCraft != 0 {
		t.Fatalf("a grandfathered milestone shows %+v, want reached with nothing earned", row)
	}
}

// "Earned +N" is what reaching it actually paid, as the server read it.
func TestMilestones_ShowWhatTheyPaid(t *testing.T) {
	tickets, unknown := 10, false
	earned := map[string]int64{}
	engine, _ := milestoneEngine(t, &fakeStore{}, &tickets, &unknown, earned)
	if row := milestoneRow(t, engine.Status(), FinishTenTicketsQuestID); row.EarnedCraft != 0 {
		t.Fatalf("an open milestone shows earned %d", row.EarnedCraft)
	}
	engine.ReachMilestone(FinishTenTicketsQuestID, 10)
	earned[FinishTenTicketsQuestID] = 10
	if row := milestoneRow(t, engine.Status(), FinishTenTicketsQuestID); row.EarnedCraft != 10 {
		t.Fatalf("a paid milestone shows earned %d", row.EarnedCraft)
	}
}

// The ten actions Ori records for its retired tiers are milestones, in list
// order after Finish 10 tickets, under their own IDs (FR43).
func TestRecordedMilestones_FollowFinishTenTicketsInOrder(t *testing.T) {
	tickets, unknown := 0, false
	engine, _ := milestoneEngine(t, &fakeStore{}, &tickets, &unknown, nil)
	var got []string
	for _, q := range engine.Status().Missions {
		if q.Section == SectionMilestones {
			got = append(got, q.ID)
			if q.Status != StatusAvailable || q.Locked || q.Target != 0 && q.ID != FinishTenTicketsQuestID {
				t.Fatalf("milestone %s on a fresh install = %+v", q.ID, q)
			}
		}
	}
	want := append([]string{FinishTenTicketsQuestID}, RecordedMilestoneIDs()...)
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("milestones = %v, want %v", got, want)
	}
}

// A recorded milestone completed before milestones shipped shows reached and is
// never paid: the engine fires nothing for a completion it already has (D14).
// One reached from now on fires the completion once, however often the action
// is repeated (FR40).
func TestRecordedMilestones_PastShowsReachedAndOnlyNewPaysOnce(t *testing.T) {
	store := &fakeStore{}
	store.state.CompletedQuests = map[string]time.Time{"t4-enable-skill": time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)}
	tickets, unknown := 0, false
	engine, completed := milestoneEngine(t, store, &tickets, &unknown, nil)

	skill := ws.Event{Type: ws.EventWorkspaceUpdated, Data: map[string]any{"action": "skill_binding_created"}}
	mcp := ws.Event{Type: ws.EventWorkspaceUpdated, Data: map[string]any{"action": "mcp_binding_created"}}
	for range 2 {
		engine.HandleEvent(skill)
		engine.HandleEvent(mcp)
	}
	if strings.Join(*completed, ",") != "t4-connect-mcp" {
		t.Fatalf("live completions = %v, want only the new milestone, once", *completed)
	}
	status := engine.Status()
	for _, id := range []string{"t4-enable-skill", "t4-connect-mcp"} {
		if row := milestoneRow(t, status, id); row.Status != StatusCompleted {
			t.Fatalf("%s = %+v, want reached", id, row)
		}
	}
	// Neither counts as a first.
	if status.CompletedCount != 0 {
		t.Fatalf("firsts completed = %d", status.CompletedCount)
	}
}

// The repaired matches read only signals Ori already publishes: a ticket given
// an agent or a schedule through the ticket update, the planner choosing a
// multi-agent run or a coordinator's delegate_task, and an agent's successful
// memory_write.
func TestRecordedMilestones_RepairedMatches(t *testing.T) {
	update := func(data map[string]any) ws.Event {
		data["update_type"] = "task_update"
		return ws.Event{Type: ws.EventWorkspaceUpdated, Data: data}
	}
	cases := []struct {
		name  string
		match func(ws.Event) bool
		yes   []ws.Event
		no    []ws.Event
	}{
		{"assigned", isTicketAssigned,
			[]ws.Event{update(map[string]any{"to": "Writer"})},
			[]ws.Event{update(map[string]any{"to": ""}), update(map[string]any{"to": "unassigned"}), update(map[string]any{"priority": 2}),
				{Type: ws.EventWorkspaceUpdated, Data: map[string]any{"to": "Writer"}}}},
		{"scheduled", isTicketScheduleEnabled,
			[]ws.Event{update(map[string]any{"schedule_enabled": true})},
			[]ws.Event{update(map[string]any{"schedule_enabled": false}), update(map[string]any{"schedule_enabled": "true"})}},
		{"multi-agent", isMultiAgentRun,
			[]ws.Event{{Type: ws.EventPlannerDecision, Data: map[string]any{"multi_agent": true}},
				{Type: ws.EventTaskToolCall, Data: map[string]any{"tool_name": "delegate_task"}}},
			[]ws.Event{{Type: ws.EventPlannerDecision, Data: map[string]any{"multi_agent": false}},
				{Type: ws.EventTaskToolCall, Data: map[string]any{"tool_name": "read_notes"}}}},
		{"memory", isMemoryWritten,
			[]ws.Event{{Type: ws.EventTaskToolResult, Data: map[string]any{"tool_name": "memory_write", "success": true}}},
			[]ws.Event{{Type: ws.EventTaskToolResult, Data: map[string]any{"tool_name": "memory_write", "success": false}},
				{Type: ws.EventTaskToolCall, Data: map[string]any{"tool_name": "memory_write"}}}},
	}
	for _, tc := range cases {
		for i, ev := range tc.yes {
			if !tc.match(ev) {
				t.Fatalf("%s: case %d did not match %+v", tc.name, i, ev)
			}
		}
		for i, ev := range tc.no {
			if tc.match(ev) {
				t.Fatalf("%s: refused case %d matched %+v", tc.name, i, ev)
			}
		}
	}
}

// Add a second agent means two agents in one workspace, not two agent
// profiles: the assistant and a workspace's manager are profiles a fresh
// install has without adding anyone.
func TestSecondAgent_IsATeamNotAProfileCount(t *testing.T) {
	var second Quest
	for _, q := range PersonalAssistantGraph().Quests {
		if q.ID == SecondAgentQuestID {
			second = q
		}
	}
	if second.Milestone == nil || second.Satisfied == nil {
		t.Fatalf("Add a second agent = %+v", second)
	}
	if second.Satisfied(Snapshot{Agents: 5}) {
		t.Fatal("five agent profiles reached it with no workspace holding two")
	}
	if !second.Satisfied(Snapshot{TeamWorkspaces: 1}) {
		t.Fatal("a workspace with two agents did not reach it")
	}
}

// Settings' quest reset reopens the firsts and keeps every milestone reached: a
// milestone never resets, and is paid once for ever (FR40).
func TestReset_KeepsMilestonesReached(t *testing.T) {
	tickets, unknown := 10, false
	engine, _ := milestoneEngine(t, &fakeStore{}, &tickets, &unknown, nil)
	engine.Complete(MeetAssistantQuestID)
	engine.ReachMilestone(FinishTenTicketsQuestID, 10)
	if err := engine.Reset(); err != nil {
		t.Fatal(err)
	}
	if engine.HasCompleted(MeetAssistantQuestID) {
		t.Fatal("reset kept a first")
	}
	if !engine.HasCompleted(FinishTenTicketsQuestID) {
		t.Fatal("reset reopened a milestone")
	}
	if status := engine.Status(); status.CompletedCount != 0 || status.ResolvedCount != 0 {
		t.Fatalf("after reset the firsts count %d done, %d resolved; Settings checks for 0", status.CompletedCount, status.ResolvedCount)
	}
}
