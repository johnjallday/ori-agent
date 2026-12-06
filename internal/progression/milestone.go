package progression

// SectionMilestones holds the quests that are reached once and stay reached:
// "Milestones" (quests-milestones FR40, FR41).
const SectionMilestones QuestSection = "milestones"

// FinishTenTicketsQuestID is "Finish 10 tickets", the counted milestone: ten
// finished tickets, counted from what Ori already records about them (D13).
// Never change it once shipped: its completion and its Craft are keyed on it.
const FinishTenTicketsQuestID = "ms-finish-ten-tickets"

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
		ID: FinishTenTicketsQuestID, Order: 1,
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
