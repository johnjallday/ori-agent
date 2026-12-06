// Package economy implements the City Economy: two earned resources (Craft and
// Harvest), the cadence tiers that price a recurring task ("a Farm"), and the
// append-only ledger both are derived from.
//
// Nothing here generates a resource on a timer. Craft comes from work the user
// did by hand, Harvest comes from Farm output the user actually opened, and
// Energy is a read-only view of tokens already spent. See
// tasks/prd-city-economy.md.
package economy

import (
	"strings"
	"time"
)

// Every tunable number in the feature lives here (PRD FR4). Nothing else in the
// feature may hardcode a cost, a cap, or a window — a week of real use is
// expected to move these values, and one file is the whole blast radius.
const (
	// CraftPerChatMessage is credited for each chat message the user sends.
	CraftPerChatMessage int64 = 1

	// ChatCraftHourlyCap bounds chat Craft per clock hour so a scripted
	// message loop cannot mint a city.
	ChatCraftHourlyCap int64 = 20

	// ChatDuplicateWindow suppresses Craft for a message identical to the
	// previous one sent within this window.
	ChatDuplicateWindow = 30 * time.Second

	// CraftPerManualTask is credited when a task the user ran by hand
	// completes. A Farm run never earns Craft (FR13).
	CraftPerManualTask int64 = 5

	// HarvestPerFarmRun is credited per Farm run when the user opens that
	// Farm's result and banks the pending runs.
	HarvestPerFarmRun int64 = 1

	// FarmBuildCost is the flat Craft price of turning a task into a Farm,
	// charged once per task at any cadence tier (FR17, FR18).
	FarmBuildCost int64 = 25

	// FilingExpansionCost is the one-time Craft price of the first HQ expansion.
	FilingExpansionCost int64 = 7

	// BackfillGrantCap bounds the one-time Craft grant an existing install
	// receives so the loop is reachable on day one (FR32).
	BackfillGrantCap int64 = 200

	// DefaultDailyEnergyTokens is the figure the Energy bar fills against
	// until the user sets their own (FR30). A gauge, never a limit.
	DefaultDailyEnergyTokens int64 = 1_000_000
)

// CraftPerStarterQuest is what one of the five larger firsts pays: the ones
// that set up the assistant, a folder, a source and the Daily Brief.
const CraftPerStarterQuest int64 = 7

// CraftPerSmallQuest is what every other first in the Quests list pays.
const CraftPerSmallQuest int64 = 3

// starterQuests are the quests that pay Craft, by quest id: every first in
// the Quests list's "Things to try" section pays once (quests-one-list D9).
//
// A brand-new install earns nothing from first-run backfill, and a quest
// already done when it started paying is never paid for the past. Retired
// quests still record the user's actions, but mint nothing. The total stays
// above a first Farm's price (see the tests).
//
// Ids are the durable identifiers from internal/progression/quests.go. A quest
// this map does not name simply pays nothing, so a renamed or retired quest
// degrades to silence rather than to a crash.
var starterQuests = map[string]int64{
	"pa-meet-assistant":     CraftPerStarterQuest,
	"pa-second-brain":       CraftPerSmallQuest,
	"pa-show-folder":        CraftPerStarterQuest,
	"pa-folder-first-look":  CraftPerStarterQuest,
	"pa-connect-source":     CraftPerStarterQuest,
	"pa-first-brief":        CraftPerStarterQuest,
	"pa-capture-first-note": CraftPerSmallQuest,
	"pa-save-first-journal": CraftPerSmallQuest,
	"pa-give-project":       CraftPerSmallQuest,
	"pa-scan-recent-apps":   CraftPerSmallQuest,
	"pa-add-weather":        CraftPerSmallQuest,
}

// StarterQuestCraft reports what completing a quest pays, and whether it pays at
// all. Exported so the quest log can show the reward rather than granting it
// silently — a reward the user cannot see teaches nothing.
func StarterQuestCraft(questID string) (int64, bool) {
	amount, ok := starterQuests[strings.TrimSpace(questID)]
	return amount, ok
}

// CraftPerWeeklyQuest is what each quest in the Quests list's "This week"
// section pays, once per week (quests-this-week D11).
const CraftPerWeeklyQuest int64 = 5

// weeklyQuests are the quests that can be finished once a week, by quest id,
// and what each pays that week. Ids are the durable identifiers from
// internal/progression/week.go. They are paid by AwardWeeklyQuestCraft, never
// by AwardQuestCraft, which pays a quest once for ever.
var weeklyQuests = map[string]int64{
	"week-read-three-briefs":   CraftPerWeeklyQuest,
	"week-finish-two-tickets":  CraftPerWeeklyQuest,
	"week-review-farm-results": CraftPerWeeklyQuest,
}

// WeeklyQuestCraft reports what a weekly quest pays in a week, and whether it
// is one.
func WeeklyQuestCraft(questID string) (int64, bool) {
	amount, ok := weeklyQuests[strings.TrimSpace(questID)]
	return amount, ok
}

// WeeklyQuestTotal is the most the weekly quests can pay in one week.
func WeeklyQuestTotal() int64 {
	var total int64
	for _, amount := range weeklyQuests {
		total += amount
	}
	return total
}

// CraftPerCountedMilestone is what a counted milestone pays when reached, once
// (quests-milestones D13).
const CraftPerCountedMilestone int64 = 10

// CraftPerMilestone is what every other milestone pays when reached, once: one
// of the actions Ori already records (D13).
const CraftPerMilestone int64 = 5

// milestones are the quests in the Quests list's "Milestones" section, by quest
// id, and what each pays when reached, once for ever (D13). A milestone
// reached before it paid is never paid for the past (D14): the progression
// engine marks those silently. Ids are the durable identifiers from
// internal/progression.
var milestones = map[string]int64{
	"ms-finish-ten-tickets": CraftPerCountedMilestone,
	"t3-second-agent":       CraftPerMilestone,
	"t3-delegate":           CraftPerMilestone,
	"t3-agent-task-done":    CraftPerMilestone,
	"t4-enable-skill":       CraftPerMilestone,
	"t4-connect-mcp":        CraftPerMilestone,
	"t4-tool-task":          CraftPerMilestone,
	"t5-create-trigger":     CraftPerMilestone,
	"t5-unattended-run":     CraftPerMilestone,
	"t6-orchestrate":        CraftPerMilestone,
	"t6-memory":             CraftPerMilestone,
}

// MilestoneCraft reports what reaching a milestone pays, and whether it is one.
func MilestoneCraft(questID string) (int64, bool) {
	amount, ok := milestones[strings.TrimSpace(questID)]
	return amount, ok
}

// MilestoneTotal is what reaching every milestone pays.
func MilestoneTotal() int64 {
	var total int64
	for _, amount := range milestones {
		total += amount
	}
	return total
}

// QuestCraft reports what any quest in the Quests list pays when finished: a
// first once, a weekly quest once a week, a milestone once. The list shows it;
// it pays nothing.
func QuestCraft(questID string) (int64, bool) {
	if amount, ok := StarterQuestCraft(questID); ok {
		return amount, true
	}
	if amount, ok := MilestoneCraft(questID); ok {
		return amount, true
	}
	return WeeklyQuestCraft(questID)
}

// StarterQuestTotal is what a user who finishes every paying quest earns. Used
// by the tests that keep this table honest against the cost of a first Farm.
func StarterQuestTotal() int64 {
	var total int64
	for _, amount := range starterQuests {
		total += amount
	}
	return total
}

// UpgradeStepCost is the Harvest price of one cadence step up, from tier n to
// tier n+1. It rises with the tier so each successive speed-up is paid for by
// more reviewed output than the last (FR4).
//
// A tier outside the 1-4 range has no step above it and costs nothing: tier 5
// is the top of the ladder and anything lower is not a real tier.
func UpgradeStepCost(n int) int64 {
	if n < 1 || n > 4 {
		return 0
	}
	return 10 * int64(n)
}

// UpgradeCost is the total Harvest price of moving from one tier to another: the
// sum of every step crossed (FR19). Daily (2) to Hourly (4) is 20 + 30 = 50.
// A decrease, or no change at all, is free (FR20).
func UpgradeCost(fromTier, toTier int) int64 {
	if fromTier < 1 || toTier <= fromTier {
		return 0
	}
	var total int64
	for tier := fromTier; tier < toTier; tier++ {
		total += UpgradeStepCost(tier)
	}
	return total
}
