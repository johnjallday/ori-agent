package progression

import (
	"strings"

	ws "github.com/johnjallday/ori-agent/internal/workspace"
)

// SectionMilestones holds the quests that are reached once and stay reached:
// "Milestones" (quests-milestones FR40, FR41).
const SectionMilestones QuestSection = "milestones"

// FinishTenTicketsQuestID is "Finish 10 tickets", the counted milestone: ten
// finished tickets, counted from what Ori already records about them (D13).
// Never change it once shipped: its completion and its Craft are keyed on it.
const FinishTenTicketsQuestID = "ms-finish-ten-tickets"

// RecordedMilestoneIDs are the later tiers' objectives shown as milestones, in
// list order: actions Ori already records, each reached once (D13, FR43). They
// keep their tier IDs, so a completion recorded before milestones existed
// shows them reached.
func RecordedMilestoneIDs() []string {
	return []string{
		"t3-second-agent", "t3-delegate", "t3-agent-task-done",
		"t4-enable-skill", "t4-connect-mcp", "t4-tool-task",
		"t5-create-trigger", "t5-unattended-run",
		"t6-orchestrate", "t6-memory",
	}
}

// SecondAgentQuestID is Add a second agent: a workspace holding two agents, a
// team rather than a soloist. Adding an agent to a workspace publishes no
// event, so the server observes it from the workspaces it already keeps.
const SecondAgentQuestID = "t3-second-agent"

// DelegateQuestID is Give an agent a ticket, and CreateTriggerQuestID is Set up
// a trigger or schedule. A ticket created with its agent or its schedule is
// observed by the server, which reads the ticket the event names.
const (
	DelegateQuestID      = "t3-delegate"
	CreateTriggerQuestID = "t5-create-trigger"
	// MemoryQuestID is Write to workspace memory. An entry saved in the Memory
	// station is observed by the server where it is saved.
	MemoryQuestID = "t6-memory"
)

// dataBool reads a boolean field from an event's data payload.
func dataBool(ev ws.Event, key string) bool {
	if ev.Data == nil {
		return false
	}
	v, _ := ev.Data[key].(bool)
	return v
}

// isTaskUpdate reports whether an event is a ticket's fields saved through the
// ticket update endpoint: a workspace.updated whose update_type is task_update.
func isTaskUpdate(ev ws.Event) bool {
	return ev.Type == ws.EventWorkspaceUpdated && dataString(ev, "update_type") == "task_update"
}

// IsAgentAssignee reports whether a ticket's "to" names an agent: not empty and
// not the "unassigned" placeholder.
func IsAgentAssignee(to string) bool {
	to = strings.TrimSpace(to)
	return to != "" && !strings.EqualFold(to, "unassigned")
}

// isTicketAssigned reports whether an event is a ticket given to an agent
// through the ticket update endpoint.
func isTicketAssigned(ev ws.Event) bool {
	return isTaskUpdate(ev) && IsAgentAssignee(dataString(ev, "to"))
}

// isTicketScheduleEnabled reports whether an event is a schedule turned on for
// a ticket through the ticket update endpoint.
func isTicketScheduleEnabled(ev ws.Event) bool {
	return isTaskUpdate(ev) && dataBool(ev, "schedule_enabled")
}

// isMultiAgentRun reports whether an event is the planner choosing a
// multi-agent run, or a coordinator delegating part of a ticket to another
// agent with its delegate_task tool.
func isMultiAgentRun(ev ws.Event) bool {
	switch ev.Type {
	case ws.EventPlannerDecision:
		return dataBool(ev, "multi_agent")
	case ws.EventTaskToolCall:
		return dataString(ev, "tool_name") == "delegate_task"
	default:
		return false
	}
}

// isMemoryWritten reports whether an event is an agent's successful
// memory_write in a ticket run.
func isMemoryWritten(ev ws.Event) bool {
	return ev.Type == ws.EventTaskToolResult && dataString(ev, "tool_name") == "memory_write" && dataBool(ev, "success")
}

// FinishTenTicketsTarget is how many finished tickets reach Finish 10 tickets.
// One threshold in this version (D15).
const FinishTenTicketsTarget = 10

// MilestoneGoal makes a quest a milestone: reached once, by a real action, and
// never reset (FR40). Reaching it is a completion like any first's, recorded in
// CompletedQuests, so it pays once and stays reached whatever happens later.
type MilestoneGoal struct {
	// Target, when above 1, makes this a counted milestone: it is reached when
	// Count reports at least Target, and its row shows "4 of 10" until then
	// (FR41). Zero or 1 means one action reaches it.
	Target int
	// Count reads how far a counted milestone has got from the per-user state
	// the server read before the status, and whether it could be read at all.
	// It is read only while the milestone is not reached.
	Count func(MissionContext) (int, bool)
}

func (g *MilestoneGoal) counted() bool { return g != nil && g.Target > 1 && g.Count != nil }

// CountsUp reports whether this is a counted milestone, reached by its count
// (ReachMilestone) rather than by one action.
func (g *MilestoneGoal) CountsUp() bool { return g.counted() }

// finishedTicketsCount reads the finished-ticket count the server filled in.
func finishedTicketsCount(ctx MissionContext) (int, bool) {
	return ctx.FinishedTickets, ctx.FinishedTicketsKnown
}

// finishTenTickets is the counted milestone's quest.
func finishTenTickets() Quest {
	return Quest{
		ID: FinishTenTicketsQuestID, Order: 1, Section: SectionMilestones,
		Milestone: &MilestoneGoal{Target: FinishTenTicketsTarget, Count: finishedTicketsCount},
		Title:     "Finish 10 tickets",
		Why:       "Ten tickets finished, in any workspace.",
		// An install already past ten when this shipped is marked reached
		// silently, by the startup pass, and paid nothing (D14).
		Satisfied: func(s Snapshot) bool { return s.FinishedTickets >= FinishTenTicketsTarget },
	}
}

// ReachMilestone records how far a counted milestone has got, and reaches it
// when count meets its target. Reaching is an ordinary live completion: the
// callback set with WithOnComplete runs, once. A milestone already reached is
// left as it is, so a count that later drops changes nothing (FR40). It
// returns true when this call reached it.
func (e *Engine) ReachMilestone(questID string, count int) bool {
	q, ok := e.questByID(questID)
	if !ok || !q.Milestone.counted() || count < q.Milestone.Target {
		return false
	}
	return e.Complete(questID)
}

// milestoneViewLocked builds a milestone's row: reached or not, and for a
// counted one its progress toward the target while not reached (FR41). A
// milestone is never locked, put off or in a tier. Caller holds the lock.
func (e *Engine) milestoneViewLocked(q Quest, mission MissionContext) QuestView {
	completedAt, done := e.state.CompletedQuests[q.ID]
	qv := QuestView{
		ID: q.ID, Tier: q.Tier, Title: q.Title, Why: q.Why, Status: StatusAvailable,
		ActionURL: q.ActionURL, ActionLabel: q.ActionLabel, Order: q.Order,
		Section: SectionMilestones,
	}
	if q.Milestone.counted() {
		target := q.Milestone.Target
		switch {
		case done:
			// Reached stays reached: the count is not read again, so a drop
			// after the fact cannot show it short.
			qv.Progress, qv.Target = target, target
		default:
			if count, known := q.Milestone.Count(mission); known {
				if count > target {
					count = target
				}
				if count < 0 {
					count = 0
				}
				qv.Progress, qv.Target = count, target
			}
		}
	}
	if done {
		qv.Status = StatusCompleted
		at := completedAt
		qv.CompletedAt = &at
		// What reaching it actually paid. One reached before milestones paid
		// anything shows no amount (D14).
		if earned := mission.MilestoneEarned[q.ID]; earned > 0 {
			qv.EarnedCraft = earned
		}
	}
	if q.Resolve != nil {
		applyPresentation(&qv, q.Resolve(mission), done)
	}
	if e.rewards != nil {
		if amount, ok := e.rewards(q.ID); ok {
			qv.RewardCraft = amount
		}
	}
	return qv
}

// MilestoneIDs returns the IDs of the graph's milestones, in graph order, for
// the server's startup pass and what each reached one paid.
func (e *Engine) MilestoneIDs() []string {
	if e == nil {
		return nil
	}
	var ids []string
	for _, q := range e.quests {
		if q.Milestone != nil {
			ids = append(ids, q.ID)
		}
	}
	return ids
}

// isMilestone reports whether questID names a milestone in this graph.
func (e *Engine) isMilestone(questID string) bool {
	q, ok := e.questByID(questID)
	return ok && q.Milestone != nil
}
