package progression

import (
	"sort"
	"strings"
	"time"
)

// SectionThisWeek holds the quests that can be finished once a week and reset
// on Monday: "This week" (quests-this-week FR30, FR31).
const SectionThisWeek QuestSection = "this_week"

// The weekly quests' persisted IDs. Never change them once shipped: recorded
// acts and the Craft paid for each week are keyed on them.
const (
	// FinishTwoTicketsQuestID is "Finish two tickets": two different tickets the
	// person started by hand, finished in the same week (FR37). A Farm's run
	// does not count.
	FinishTwoTicketsQuestID = "week-finish-two-tickets"
	// ReadThreeBriefsQuestID is "Read three Daily Briefs": three different
	// days' briefs shown in the HQ's Daily Brief station in the same week
	// (FR37). The same day's brief read again counts once.
	ReadThreeBriefsQuestID = "week-read-three-briefs"
	// ReviewFarmResultsQuestID is "Review a Farm's results": a Farm's new
	// results opened, which is what collects their Harvest. Opening one with
	// nothing new does not count (FR33).
	ReviewFarmResultsQuestID = "week-review-farm-results"
)

// WeeklyGoal makes a quest one that can be finished once a week: it is done for
// a week once Target different acts of its kind were recorded in that week, and
// open again from the next Monday (FR30, FR33).
type WeeklyGoal struct {
	// Target is how many different acts finish the quest. Below 1 means 1.
	Target int
}

func (g *WeeklyGoal) target() int {
	if g == nil || g.Target < 1 {
		return 1
	}
	return g.Target
}

// Week is one week of the "This week" section: Monday 00:00 to the next Monday
// 00:00 in the time zone of the clock that read it (FR30).
type Week struct {
	// Key names the week by its Monday's date, "2006-01-02". It is worked out
	// from the calendar date, never by adding hours, so every moment of a week
	// has the same key on either side of a daylight-saving change.
	Key string
	// Start and End are that Monday's and the next Monday's 00:00, as the clock's
	// time zone has them.
	Start time.Time
	End   time.Time
}

// WeekOf returns the week t falls in, in t's own time zone. The week is worked
// out from the clock every time the list is read (FR36): nothing is stored to
// say a week has begun, so a server that was off across a Monday, or a clock
// that was moved, simply reads the week it is in now.
func WeekOf(t time.Time) Week {
	year, month, day := t.Date()
	sinceMonday := (int(t.Weekday()) + 6) % 7
	monday := day - sinceMonday
	loc := t.Location()
	return Week{
		Key:   time.Date(year, month, monday, 0, 0, 0, 0, time.UTC).Format("2006-01-02"),
		Start: time.Date(year, month, monday, 0, 0, 0, 0, loc),
		End:   time.Date(year, month, monday+7, 0, 0, 0, 0, loc),
	}
}

// weeklyActsKept is how long a recorded act is kept. Only the current week is
// ever counted; the rest is kept a while so a clock moved back a few weeks still
// finds what was done then.
const weeklyActsKept = 8 * 7 * 24 * time.Hour

// weeklyActKey is the record of one act in ProgressionState.WeeklyActs: the
// quest, the week it was done in, and what it was. The same act in the same week
// has the same key, so it counts once (FR33).
func weeklyActKey(questID, weekKey, ref string) string {
	return questID + "|" + weekKey + "|" + ref
}

// weeklyActsLocked returns the times of the acts recorded for a quest in a week,
// oldest first. Caller holds the lock.
func (e *Engine) weeklyActsLocked(questID, weekKey string) []time.Time {
	prefix := weeklyActKey(questID, weekKey, "")
	var times []time.Time
	for key, at := range e.state.WeeklyActs {
		if strings.HasPrefix(key, prefix) {
			times = append(times, at)
		}
	}
	sort.Slice(times, func(i, j int) bool { return times[i].Before(times[j]) })
	return times
}

// pruneWeeklyActsLocked drops acts older than weeklyActsKept. Caller holds the
// lock.
func (e *Engine) pruneWeeklyActsLocked(now time.Time) {
	for key, at := range e.state.WeeklyActs {
		if now.Sub(at) > weeklyActsKept {
			delete(e.state.WeeklyActs, key)
		}
	}
}

// RecordWeeklyAct records that the person did one act toward a weekly quest:
// ref names the act (a ticket's ID, a brief's date), so the same act counts once
// in a week (FR33). Only acts count, never visits or time passing (FR32): the
// caller is the code that observed the act.
//
// When the act leaves the quest at its target for this week, the callback set
// with WithOnWeeklyEarned runs with the week, outside the lock. It runs again
// for each further act that week, which is harmless because the reward is paid
// once per quest and week (economy.AwardWeeklyQuestCraft), and it heals a
// payment that a failure or a crash left undone.
//
// It returns true when the act was new. An unknown or non-weekly quest, or an
// empty ref, records nothing.
func (e *Engine) RecordWeeklyAct(questID, ref string) bool {
	ref = strings.TrimSpace(ref)
	q, ok := e.questByID(questID)
	if !ok || q.Weekly == nil || ref == "" {
		return false
	}

	e.mu.Lock()
	now := e.now()
	week := WeekOf(now)
	key := weeklyActKey(q.ID, week.Key, ref)
	if _, seen := e.state.WeeklyActs[key]; seen {
		e.mu.Unlock()
		return false
	}
	if e.state.WeeklyActs == nil {
		e.state.WeeklyActs = map[string]time.Time{}
	}
	e.state.WeeklyActs[key] = now
	e.pruneWeeklyActsLocked(now)
	earned := len(e.weeklyActsLocked(q.ID, week.Key)) >= q.Weekly.target()
	err := e.persistLocked()
	e.mu.Unlock()

	if err != nil {
		// As in Complete: the act stays in e.state and is saved by the next
		// successful persist, but nothing is paid for an act not yet saved.
		return false
	}
	if earned && e.onWeeklyEarned != nil {
		e.onWeeklyEarned(q, week)
	}
	return true
}

// SettleWeekly runs the WithOnWeeklyEarned callback for every weekly quest
// already earned this week. It is the startup pass for a payment that a crash
// between saving the act and paying for it left undone; the reward is paid once
// per quest and week, so running it again pays nothing.
func (e *Engine) SettleWeekly() {
	if e == nil || e.onWeeklyEarned == nil {
		return
	}
	e.mu.Lock()
	week := WeekOf(e.now())
	var earned []Quest
	for _, q := range e.quests {
		if q.Weekly != nil && len(e.weeklyActsLocked(q.ID, week.Key)) >= q.Weekly.target() {
			earned = append(earned, q)
		}
	}
	e.mu.Unlock()
	for _, q := range earned {
		e.onWeeklyEarned(q, week)
	}
}

// weeklyShownLocked reports whether a weekly quest belongs in the list: it can
// apply to this person (FR38), or it was already earned this week, which is
// never hidden. Caller holds the lock.
func (e *Engine) weeklyShownLocked(q Quest, mission MissionContext, week Week) bool {
	if q.Retired {
		return false
	}
	if q.Applies == nil || q.Applies(mission) {
		return true
	}
	return len(e.weeklyActsLocked(q.ID, week.Key)) >= q.Weekly.target()
}

// weeklyViewLocked builds a weekly quest's row for this week: its progress
// toward the target and, once there, done with the moment it got there (FR31).
// A weekly quest is never locked, skipped or in a tier. Caller holds the lock.
func (e *Engine) weeklyViewLocked(q Quest, mission MissionContext, week Week) QuestView {
	acts := e.weeklyActsLocked(q.ID, week.Key)
	target := q.Weekly.target()
	progress := len(acts)
	if progress > target {
		progress = target
	}
	qv := QuestView{
		ID: q.ID, Tier: q.Tier, Title: q.Title, Why: q.Why, Status: StatusAvailable,
		ActionURL: q.ActionURL, ActionLabel: q.ActionLabel, Order: q.Order,
		Section: SectionThisWeek, Progress: progress, Target: target,
	}
	done := len(acts) >= target
	if done {
		qv.Status = StatusCompleted
		at := acts[target-1]
		qv.CompletedAt = &at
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
