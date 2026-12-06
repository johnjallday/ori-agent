package progression

import (
	"time"

	"github.com/johnjallday/ori-agent/internal/types"
)

// StateStore loads and persists progression state. The onboarding manager
// implements it structurally, keeping app_state.json's single serialized
// writer. Tests use an in-memory fake.
type StateStore interface {
	GetProgression() types.ProgressionState
	SetProgression(types.ProgressionState) error
}

// Snapshot is a point-in-time count of existing state, gathered once by the
// startup backfill scan and fed to each quest's Satisfied predicate. Fields
// are best-effort: a Scanner fills what it can cheaply read; a zero field just
// means that quest is not grandfathered and will complete live instead.
type Snapshot struct {
	Workspaces        int
	Notes             int
	TasksStarted      int
	AgentTasksDone    int
	Agents            int
	SkillsBound       int
	MCPServers        int
	Triggers          int
	ScheduledTasks    int
	OrchestrationRuns int
	MemoryWrites      int
	ChatMessages      int
	// Personalized is true when the user has filled out their profile
	// (interests / work style) on the Personalize page.
	Personalized bool
	// HasPersonalHQ is true when the user already has a valid Personal HQ
	// designation, grandfathering the optional t2-build-hq quest.
	HasPersonalHQ bool
	// FirstAssignmentCompleted is the plan branch of Connect one source.
	FirstAssignmentCompleted bool

	// The starter missions' grandfathering evidence.

	// AssistantHired is true when the personal-assistant relationship owns a
	// hired profile (Meet your assistant): relationship status awaiting_hq
	// (projected to clients as needs_hq), provisioning_hq, active, or paused.
	// not_hired, hiring, and repair_needed never count.
	AssistantHired bool
	// LegacyTidyCompleted is true when the retired Tidy your Downloads mission
	// was completed, which grandfathers Show your assistant a folder.
	LegacyTidyCompleted bool
	// LinkedProjectWorkspaces counts active workspaces whose primary project
	// directory is a folder outside the workspace's own folder: a folder the
	// user linked, not one a blueprint scaffolded.
	LinkedProjectWorkspaces int
	// FileJanitorReady is true when a File Janitor workspace's setup wizard has
	// reached ready (Tidy your Downloads).
	FileJanitorReady bool
	// FolderFirstTaskFinished is true when the first look of any folder the
	// user showed the assistant has already finished with a result, which
	// grandfathers See what your assistant found.
	FolderFirstTaskFinished bool
	// EmailOpsReady is true when the guided email setup has been ready once.
	EmailOpsReady bool
	// CalendarReady is true when a Calendar Ops workspace has a ready binding.
	CalendarReady bool
	// ProjectWorkspaces counts active workspaces that are neither HQ nor one of
	// the starter blueprints, the project branch of Connect one source.
	ProjectWorkspaces int
	// HasBriefRevision is true when HQ already has a Daily Brief revision.
	HasBriefRevision bool
	// SecondBrainConnected is true when a notes folder is connected to the
	// HQ, which grandfathers the second-brain mission.
	SecondBrainConnected bool
	// SecondBrainCaptured, SecondBrainJournaled and SecondBrainProject are true
	// when a second brain Ori set up already holds a capture, a journal or a
	// project note. They ground the first-week missions in what is on disk.
	SecondBrainCaptured  bool
	SecondBrainJournaled bool
	SecondBrainProject   bool
	// LegacyFirstDayCompleted is true when the retired Plan my first day quest
	// was completed before the starter missions replaced it.
	LegacyFirstDayCompleted bool
	// BriefWeatherOn is true when the HQ's Daily Brief already has weather
	// turned on, which grandfathers Add weather to your Daily Brief.
	BriefWeatherOn bool
	// FinishedTickets counts the tickets already finished in every active
	// workspace. Ten or more marks Finish 10 tickets reached without paying
	// (quests-milestones D14).
	FinishedTickets int
	// TeamWorkspaces counts active workspaces, not groups, that hold two or more
	// agents: Add a second agent already reached.
	TeamWorkspaces int
}

// Scanner produces a Snapshot of existing state for the backfill scan. The
// concrete implementation (reading workspace/agent/trigger stores) is wired in
// the server; the interface keeps the engine unit-testable.
type Scanner interface {
	Scan() Snapshot
}

// ScannerFunc adapts a function to the Scanner interface.
type ScannerFunc func() Snapshot

// Scan calls the wrapped function.
func (f ScannerFunc) Scan() Snapshot { return f() }

// QuestStatus is the display status of a quest for the API/UI.
type QuestStatus string

const (
	// StatusCompleted means the quest's action has been observed.
	StatusCompleted QuestStatus = "completed"
	// StatusAvailable means the quest is in the current tier and actionable.
	StatusAvailable QuestStatus = "available"
	// StatusLocked means the quest belongs to a tier above the current one
	// (shown dimmed). Note: detection still runs for locked quests, so a user
	// who jumps ahead completes them immediately regardless of this status.
	StatusLocked QuestStatus = "locked-tier"
	// StatusSkipped means an optional quest was put off ("Do this later"). It
	// counts as resolved for current-tier/TierView purposes but never as
	// completed, so it stays an open row and AllComplete waits for it (FR6). A
	// later real action replaces it with StatusCompleted. A quest that cannot
	// apply to this person is never reported as skipped: it is left out of the
	// view (FR5).
	StatusSkipped QuestStatus = "skipped"
)

// QuestSection names the section of the Quests list a quest belongs to (FR2).
// The browser titles each section; the server only says which one.
type QuestSection string

const (
	// SectionFirsts holds the quests done once, in any order: "Things to try".
	SectionFirsts QuestSection = "firsts"
)

// QuestView is the API representation of a quest.
type QuestView struct {
	ID          string      `json:"id"`
	Tier        int         `json:"tier"`
	Title       string      `json:"title"`
	Why         string      `json:"why"`
	Status      QuestStatus `json:"status"`
	CompletedAt *time.Time  `json:"completed_at,omitempty"`
	SkippedAt   *time.Time  `json:"skipped_at,omitempty"`
	ActionURL   string      `json:"action_url,omitempty"`
	ActionLabel string      `json:"action_label,omitempty"`
	// Optional mirrors Quest.Optional so the UI can offer Skip only where
	// valid.
	Optional bool `json:"optional,omitempty"`
	// RewardCraft is the Craft this quest pays on completion, or 0 when it pays
	// nothing. Filled from a resolver the server injects (see WithRewards), so
	// this package stays a generic quest engine and the economy keeps its prices
	// in one file. Shown by the quest log: a reward the user cannot see teaches
	// them nothing about where resources come from.
	RewardCraft int64 `json:"reward_craft,omitempty"`
	// Featured and Order mirror Quest: the card reads Status.Missions, which
	// holds only featured quests in Order.
	Featured bool `json:"featured,omitempty"`
	Order    int  `json:"order,omitempty"`
	// Section is the part of the Quests list this quest is shown in. Every
	// featured quest has one; the panels group rows by it, so a new kind of
	// quest needs no new contract (FR2).
	Section QuestSection `json:"section,omitempty"`
	// InProgress is true when an unresolved mission has been started but not
	// finished, so the card can say "In progress" instead of "Ready".
	InProgress bool `json:"in_progress,omitempty"`
	// Locked is true when an unresolved quest waits on its LockedUntil quest.
	// The widget renders it with LockedReason and no action; it never decides
	// locking itself. Unrelated to StatusLocked, which is about tiers.
	Locked       bool   `json:"locked,omitempty"`
	LockedReason string `json:"locked_reason,omitempty"`
	// LockedAction is the one button that opens the lock, when there is one.
	LockedAction *LockedActionView `json:"locked_action,omitempty"`
	// Progress and Target are a weekly quest's count for this week, "1 of 3"
	// (FR31), or a counted milestone's, "4 of 10" (quests-milestones FR41).
	// Progress never exceeds Target. Both are 0 on any other quest, and on a
	// counted milestone whose count could not be read.
	Progress int `json:"progress,omitempty"`
	Target   int `json:"target,omitempty"`
	// EarnedCraft is the Craft a reached milestone actually paid, shown as
	// "Earned +N". 0 when it paid nothing, as for one reached before milestones
	// paid (D14).
	EarnedCraft int64 `json:"earned_craft,omitempty"`
}

// WeekView is the "This week" section's week as the panels need it.
type WeekView struct {
	// Key names the week by its Monday's date, "2006-01-02".
	Key string `json:"key"`
	// ResetsAt is the next Monday's 00:00 on this computer's clock, when every
	// weekly quest opens again.
	ResetsAt time.Time `json:"resets_at"`
	// Earned counts the weekly quests done this week, of Total shown (FR34).
	Earned int `json:"earned"`
	Total  int `json:"total"`
}

// LockedActionView is a lock's fix as the browser sees it.
type LockedActionView struct {
	Kind  string `json:"kind"`
	Label string `json:"label"`
}

// TierView groups a tier's quests for the API.
type TierView struct {
	Tier int    `json:"tier"`
	Name string `json:"name"`
	// Complete is true when every quest in the tier is resolved: completed or
	// (for optional quests) skipped.
	Complete bool        `json:"complete"`
	Quests   []QuestView `json:"quests"`
}

// Status is the full progression snapshot returned by the API.
type Status struct {
	Tiers       []TierView `json:"tiers"`
	CurrentTier int        `json:"current_tier"`
	TotalTiers  int        `json:"total_tiers"`
	// CompletedCount is the number of shown quests whose underlying action was
	// actually observed (live event, backfill, or direct Complete). It never
	// counts a skipped optional quest.
	CompletedCount int `json:"completed_count"`
	// ResolvedCount is CompletedCount plus skipped optional quests, which is
	// what tier advancement is driven by.
	ResolvedCount int `json:"resolved_count"`
	// TotalCount is every quest shown: a quest that cannot apply to this
	// person is not counted (FR5).
	TotalCount int `json:"total_count"`
	// AllComplete is true when every shown quest is completed. A quest put off
	// keeps it false (FR14).
	AllComplete bool `json:"all_complete"`
	Dismissed   bool `json:"dismissed"`
	// NextQuest is what the "Next up" card offers (see nextQuest), or nil when
	// nothing is open.
	NextQuest *QuestView `json:"next_quest,omitempty"`
	// Missions are the graph's featured quests in Order, then its weekly quests
	// in Order, then its milestones in Order, resolved for the current user. The
	// Quests card renders from this, never from quest IDs it knows. Empty for a
	// graph with none of them.
	//
	// The counts above, AllComplete and NextQuest are the firsts' alone: a
	// weekly quest is counted in Week, and a milestone by its own row.
	Missions []QuestView `json:"missions"`
	// Week is this week's "This week" section, or nil when no weekly quest
	// applies to this person (FR38).
	Week *WeekView `json:"week,omitempty"`
}
