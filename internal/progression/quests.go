// Package progression implements the onboarding quest-log: a built-in,
// tiered set of "quests" that guide a new user from their first message to
// advanced multi-agent automation. Quests complete automatically when the
// server observes the real action (via the workspace event bus) or when a
// startup backfill scan finds the action was already done on an existing
// install. The package is purely additive — it never gates or hides any
// feature.
package progression

import (
	"strings"

	ws "github.com/johnjallday/ori-agent/internal/workspace"
)

// TotalTiers is the number of tiers in the built-in quest graph.
const TotalTiers = 6

// PersonalAssistantFirstDayQuestID was the PAF cohort's featured first mission
// before the starter missions. It is no longer in any graph, but the ID stays
// because completions are persisted by it: a recorded completion is evidence
// that the user already connected a source (see ConnectSourceQuestID).
const PersonalAssistantFirstDayQuestID = "t1-plan-first-day"

// The starter missions' persisted IDs. Never change them once shipped.
const (
	// MeetAssistantQuestID is Mission 01: the personal assistant hired from the
	// Agents page. It completes from the durable hire, never from a browser
	// claim, and every later mission is locked until it does.
	MeetAssistantQuestID = "pa-meet-assistant"
	// TidyDownloadsQuestID was Mission 03 before Show your assistant a folder:
	// a File Janitor workspace whose setup wizard reached ready. It is no
	// longer in the graph, but persisted completions still carry the ID and
	// grandfather the new mission.
	TidyDownloadsQuestID = "pa-tidy-downloads"
	// ShowFolderQuestID is Mission 02: the user showed the assistant a folder
	// and accepted what it offered — a workspace linked to the folder, or a
	// tidy through File Janitor. It completes from the server-observed
	// outcome, never from a browser claim.
	ShowFolderQuestID = "pa-show-folder"
	// FolderFirstLookQuestID is Mission 03: the assistant took its one
	// read-only first look at a folder the user showed it and reported back.
	// It completes when that task finishes with a result, observed on the
	// server, never from a browser claim. This is the mission that pays for
	// the folder story, so it pays on what the agent did, not on the setup.
	FolderFirstLookQuestID = "pa-folder-first-look"
	// ConnectSourceQuestID is Mission 04: one source connected, chosen from the
	// hire's focus areas.
	ConnectSourceQuestID = "pa-connect-source"
	// FirstBriefQuestID is Mission 05: the Daily Brief station in My HQ showing
	// a brief.
	FirstBriefQuestID = "pa-first-brief"
	// SecondBrainQuestID is the optional Connect your second brain mission,
	// between Build My HQ and Show your assistant a folder. It completes when
	// a notes folder is connected to the HQ, observed on the server.
	SecondBrainQuestID = "pa-second-brain"
	// CaptureFirstNoteQuestID, SaveFirstJournalQuestID and GiveProjectQuestID are
	// the second brain's first-week missions, in the Daily loop. Each completes
	// from what Ori wrote into a second brain it set up, observed on the server,
	// never from a browser claim: a capture note, a journal note, a project note.
	CaptureFirstNoteQuestID = "pa-capture-first-note"
	SaveFirstJournalQuestID = "pa-save-first-journal"
	GiveProjectQuestID      = "pa-give-project"
	// ScanRecentAppsQuestID is Scan recent apps: done when the person saves the
	// choice they reviewed in the HQ's Quests panel, "Save none" included,
	// observed by the server that saves it (quests-one-list FR11).
	ScanRecentAppsQuestID = "pa-scan-recent-apps"
	// AddWeatherQuestID is Add weather to your Daily Brief: done when weather is
	// turned on in the brief, observed where the brief's weather is saved
	// (FR12). "Not now" on the weather invitation puts it off.
	AddWeatherQuestID = "pa-add-weather"
)

// The Quests panel paths a link to the HQ can open (FR13): the HQ page reads
// them from its `quests` query parameter.
const (
	HQQuestsPathApps    = "apps"
	HQQuestsPathWeather = "weather"
)

// SecondBrainFirstWeekQuestIDs are the first-week missions, for the code that
// completes, reconciles or skips them together.
func SecondBrainFirstWeekQuestIDs() []string {
	return []string{CaptureFirstNoteQuestID, SaveFirstJournalQuestID, GiveProjectQuestID}
}

// SecondBrainActionURL opens Home with the assistant's second-brain chooser.
const SecondBrainActionURL = "/?quest=second-brain"

// SecondBrainProjectActionURL opens the drawer on the project question (Issue 776
// FR20), so Give Ori a project asks it instead of showing the connection card.
const SecondBrainProjectActionURL = "/?quest=second-brain-project"

// MeetAssistantActionURL starts Ori's deterministic Mission 01 walkthrough from
// its first step, on Home: Ori points at the Agents nav entry and the user
// clicks it, then the Agents page walks them through the New Agent panel's
// assistant preset. Starting where the user is, rather than jumping to the
// Agents page, is what shows them every click.
const MeetAssistantActionURL = "/?quest=meet-assistant"

// TidyDownloadsActionURL started the retired Tidy your Downloads walkthrough.
// Kept so persisted state that names it still loads.
const TidyDownloadsActionURL = "/?quest=tidy-downloads"

// ShowFolderActionURL opens Home with the assistant's folder chooser.
const ShowFolderActionURL = "/?quest=show-folder"

// FolderFirstLookActionURL is Mission 03's in-place action: on Home the Quests
// card starts (or retries) the first look without a page change, and a plain
// navigation to it opens the assistant drawer on the folder's receipt.
const FolderFirstLookActionURL = "/?quest=folder-first-look"

// PlanFirstDayActionURL opens the existing first-assignment flow, the plan
// branch of Mission 04.
const PlanFirstDayActionURL = "/?quest=plan-first-day"

// MissionContext is the per-user state a featured mission resolves its card
// from. The server fills it from the services that own each fact, so this
// package never imports them.
type MissionContext struct {
	// FocusAreas are the focus-area values the user chose at hire.
	FocusAreas []string
	// FileJanitor is the user's File Janitor workspace, or nil when none exists.
	FileJanitor *MissionWorkspace
	// EmailQuestStarted is true when the guided email setup exists but is not
	// ready yet.
	EmailQuestStarted bool
	// EmailQuestURL opens the guided email setup. The server passes it in so
	// this package does not import the host quest catalog.
	EmailQuestURL string
	// ModelConfigured is true when a model is available to generate a brief.
	ModelConfigured bool
	// DailyBriefURL opens the Daily Brief station's panel in My HQ, or is empty
	// when there is no Personal HQ. The server passes it in so this package
	// does not need to know how a workspace route is built.
	DailyBriefURL string
	// CalendarConnectURL is where "Connect your calendar" leads: the HQ's
	// Calendar station where the calendars on this Mac can be connected, or
	// empty for today's creator path (CalendarOpsCreateURL).
	CalendarConnectURL string
	// FolderFirstTask is the first look of the folder workspace the user most
	// recently set up from the assistant's offer. The zero value means there is
	// none.
	FolderFirstTask MissionFirstTask
	// SecondBrainVault names the Obsidian vault Ori found, for the second-brain
	// mission's card ("Found: Second Brain"); "" when none was found.
	SecondBrainVault string
	// NotesDeclined is true when the person answered that they keep no notes
	// and has connected none since. No notes quest applies to them (FR5).
	NotesDeclined bool
	// NotesNotOris is true when the connected notes folder is one the person
	// brought, which Ori never writes to. The first-week quests complete from
	// what Ori writes there, so they cannot apply.
	NotesNotOris bool
	// RecentAppsUnavailable is true when this computer cannot report recently
	// used apps (an unsupported platform, or a scan that found the evidence
	// unavailable). Scan recent apps cannot apply then (FR5).
	RecentAppsUnavailable bool
	// WeatherUnavailable is true when no weather provider is available, so Add
	// weather to your Daily Brief cannot apply (FR5).
	WeatherUnavailable bool
	// HQQuestsURL opens the user's Personal HQ, where the quests that run in its
	// Quests panel start; "" when there is no HQ. The server passes it in so
	// this package does not need to know how a workspace route is built.
	HQQuestsURL string
	// CanRunTickets is true when the person has a workspace with an agent, where
	// a ticket can be run. Finish two tickets cannot apply without one (FR38).
	CanRunTickets bool
	// HasFarm is true when the person has at least one Farm. Review a Farm's
	// results cannot apply without one (FR38).
	HasFarm bool
	// FarmResultURL opens the results of a Farm that has something new to open,
	// or is "" when no Farm has. The server builds it from the Farm's workspace.
	FarmResultURL string
	// FinishedTickets is how many tickets are finished, across every active
	// workspace, for Finish 10 tickets; FinishedTicketsKnown is false when the
	// count could not be read, and the row then shows no count. The server
	// keeps the count rather than reading every workspace on each poll, and
	// skips it once the milestone is reached.
	FinishedTickets      int
	FinishedTicketsKnown bool
	// MilestoneEarned is the Craft each reached milestone actually paid, by
	// quest ID. A milestone reached before milestones paid is absent (D14).
	MilestoneEarned map[string]int64
}

// hqQuestsLink opens the HQ's Quests panel on path, or is "" without an HQ.
func hqQuestsLink(ctx MissionContext, path string) string {
	base := strings.TrimSpace(ctx.HQQuestsURL)
	if base == "" {
		return ""
	}
	separator := "?"
	if strings.Contains(base, "?") {
		separator = "&"
	}
	return base + separator + "quests=" + path
}

// notesApply reports whether the notes quests apply: the person did not say
// they keep no notes.
func notesApply(ctx MissionContext) bool { return !ctx.NotesDeclined }

// notesWritableApply reports whether the first-week quests apply: notes apply,
// and they are in a folder Ori writes to.
func notesWritableApply(ctx MissionContext) bool { return notesApply(ctx) && !ctx.NotesNotOris }

// MissionWorkspace identifies a workspace a mission points at.
type MissionWorkspace struct {
	Slug        string
	WizardReady bool
}

// MissionFirstTaskState is where a folder's first look stands.
type MissionFirstTaskState string

const (
	// MissionFirstTaskNone means there is no folder workspace with a first
	// look. The empty string means the same.
	MissionFirstTaskNone MissionFirstTaskState = "none"
	// MissionFirstTaskSeeded means the task waits for its one start.
	MissionFirstTaskSeeded MissionFirstTaskState = "seeded"
	// MissionFirstTaskRunning means the agent is looking now.
	MissionFirstTaskRunning MissionFirstTaskState = "running"
	// MissionFirstTaskWaiting means the look paused to ask the user something.
	MissionFirstTaskWaiting MissionFirstTaskState = "waiting"
	// MissionFirstTaskFinished means a look finished with a result.
	MissionFirstTaskFinished MissionFirstTaskState = "finished"
	// MissionFirstTaskFailed means the last attempt left no result.
	MissionFirstTaskFailed MissionFirstTaskState = "failed"
)

// MissionFirstTask is what Mission 03 resolves its card from. Every route is
// built by the server from the workspace's slug.
type MissionFirstTask struct {
	WorkspaceName  string
	WorkspaceRoute string
	// FolderName is the base name of the linked folder, never a path.
	FolderName string
	State      MissionFirstTaskState
	// CanStart is true when a click would start the seeded task now. Blocked
	// is the one sentence that says why a seeded task cannot start, or what a
	// waiting one needs.
	CanStart bool
	Blocked  string
	// BlockedURL and BlockedLabel point at the fix when it is not in the
	// workspace (a missing model is fixed in Settings). Empty opens the
	// workspace.
	BlockedURL   string
	BlockedLabel string
	// TicketRoute opens the first look's full report.
	TicketRoute string
	// Assessment says the first look is a software project's read-only
	// assessment, run under Ori's own recipe: the card words it as one. For an
	// assessment that did not finish, CanRetry says whether it can be tried
	// again now; when it cannot, Blocked and BlockedURL say what to repair.
	Assessment bool
	CanRetry   bool
}

// MissionPresentation is what a mission's Resolve returns. An empty string
// keeps the quest's static value, so a Resolve that has nothing to change
// returns the zero value.
type MissionPresentation struct {
	Title       string
	Why         string
	ActionURL   string
	ActionLabel string
	// InProgress is true when the user has started the mission but not
	// finished it. It is ignored once the quest is completed or skipped.
	InProgress bool
	// Hint is a sentence appended to the why line only while the mission is
	// open, for advice that stops being true once it is done.
	Hint string
}

// Graph is a quest graph together with its tier metadata. Tier names belong
// to the graph because a cohort can rename its tiers without touching another.
type Graph struct {
	Quests     []Quest
	TierNames  map[int]string
	TotalTiers int
}

// BuiltinGraph returns the built-in quests with their original tier names.
func BuiltinGraph() Graph {
	return Graph{Quests: BuiltinQuests(), TierNames: builtinTierNames(), TotalTiers: TotalTiers}
}

// Quest is one objective in the onboarding quest graph.
type Quest struct {
	// ID is a stable identifier persisted in progression state. Never change
	// an existing ID — completions are keyed on it.
	ID    string
	Tier  int
	Title string
	// Why is the one-line "why this matters" shown for the next quest.
	Why string
	// Match reports whether a live event completes this quest. nil means the
	// quest is not event-driven (it completes only via backfill or a direct
	// Complete call from a non-event code path, e.g. renaming the assistant).
	Match func(ev ws.Event) bool
	// Satisfied reports whether the backfill snapshot of existing state already
	// satisfies this quest. nil means the quest cannot be backfilled and will
	// only ever complete live.
	Satisfied func(s Snapshot) bool
	// ActionURL, when set, is where the widget links an incomplete quest so the
	// user can act on it. ActionLabel is the link text. Empty means the action
	// happens inline (e.g. the home chat box) with no separate destination.
	ActionURL   string
	ActionLabel string
	// Optional marks a quest the user may explicitly skip via Engine.Skip
	// instead of completing. Skipping a non-optional quest is rejected. A
	// skipped optional quest counts as resolved for current-tier/TierView
	// completion so it never keeps later tiers locked, but it is never
	// recorded in CompletedQuests — only a real observed action (live event,
	// backfill, or direct Complete call) does that.
	Optional bool
	// Featured marks a starter mission: the Quests card shows the first
	// unresolved featured quest, ordered by Order (1-based). Non-featured quests
	// carry Order 0.
	Featured bool
	Order    int
	// Retired omits this quest from the status view only. Its event matching,
	// completion, skip, and backfill history stay fully functional.
	Retired bool
	// LockedUntil names the quest that must be completed before this one is
	// offered. Until then the status view marks it Locked, with the reason
	// "<that quest's title> first". Locking is presentation only: Match,
	// Complete, and Backfill still run, so a user who somehow does the work
	// early still gets credit.
	LockedUntil string
	// LockedReason, when set, replaces the "<gate title> first" sentence shown
	// while the quest is locked, for a gate whose own title does not read well
	// (a retired quest's).
	LockedReason string
	// LockedAction, when set, is the one thing the user can press to open the
	// lock. The widget shows it instead of the quest's own action.
	LockedAction *LockedAction
	// Resolve, when set, fills the card's title, why, and action from per-user
	// state at status time. See MissionContext.
	Resolve func(MissionContext) MissionPresentation
	// Section is the part of the Quests list the quest is shown in. Empty on a
	// featured quest means SectionFirsts.
	Section QuestSection
	// Applies, when set, reports whether the quest can apply to this person at
	// all, from per-user state read at status time. One that cannot is left out
	// of the list and its counts (FR5) until it can, unless it is already done.
	// This is never stored: "cannot apply" is worked out on every read, and
	// the persisted skipped state means only "put off" (FR6).
	Applies func(MissionContext) bool
	// Weekly, when set, makes this a quest that can be finished once a week, in
	// the "This week" section: its acts are recorded with RecordWeeklyAct and it
	// never enters CompletedQuests. It is never locked, skipped or tiered.
	Weekly *WeeklyGoal
	// Milestone, when set, makes this a quest that is reached once and stays
	// reached, in the "Milestones" section (quests-milestones FR40). Reaching it
	// is a completion, so it pays once; a reset keeps it. It is never locked,
	// skipped or tiered.
	Milestone *MilestoneGoal
}

// LockedAction names what opens a lock: Kind is a stable word the browser maps
// to behaviour ("hq_card" opens the assistant drawer on its Home base card),
// Label is the button text.
type LockedAction struct {
	Kind  string
	Label string
}

// LockedActionHQCard is the Kind that opens the Home base card.
const LockedActionHQCard = "hq_card"

// builtinTierNames maps a built-in tier number to its display name. It is
// built per call so no graph can mutate another's names.
func builtinTierNames() map[int]string {
	return map[int]string{
		1: "First Contact",
		2: "Establish a Base",
		3: "Recruit",
		4: "Equip",
		5: "Automate",
		6: "Command",
	}
}

// TierName returns the built-in graph's display name for a tier, or "" if
// unknown. A cohort graph's names come from its Graph.TierNames instead.
func TierName(tier int) string { return builtinTierNames()[tier] }

// onEvent builds a Match that fires on any of the given event types.
func onEvent(types ...ws.EventType) func(ws.Event) bool {
	return func(ev ws.Event) bool {
		for _, t := range types {
			if ev.Type == t {
				return true
			}
		}
		return false
	}
}

// dataString reads a string field from an event's data payload.
func dataString(ev ws.Event, key string) string {
	if ev.Data == nil {
		return ""
	}
	v, _ := ev.Data[key].(string)
	return strings.TrimSpace(v)
}

// onWorkspaceAction builds a Match for a workspace.updated event carrying a
// specific "action" in its data payload. Skill and MCP binding changes are
// published this way rather than as dedicated event types.
func onWorkspaceAction(action string) func(ws.Event) bool {
	return func(ev ws.Event) bool {
		return ev.Type == ws.EventWorkspaceUpdated && dataString(ev, "action") == action
	}
}

// BuildHQQuestID is the optional Personal HQ objective. It remains observable
// and completable, but the HQ confirm card replaces it on the mission board.
const BuildHQQuestID = "t2-build-hq"

// GuidedBuildHQActionURL opens Ori's deterministic Personal HQ walkthrough.
//
// It deliberately carries no focus parameter. A focus would preselect the
// reserved landmark; the quest highlights it and waits for the user's own
// selection, which is the first real interaction of the walkthrough.
const GuidedBuildHQActionURL = "/?quest=build-hq"

// PersonalAssistantQuests returns the cohort graph's quests. See
// PersonalAssistantGraph.
func PersonalAssistantQuests() []Quest { return PersonalAssistantGraph().Quests }

// The lock reasons the Quests list shows under a locked row (FR4).
const (
	lockedAfterHQ     = "After you build your HQ"
	lockedAfterNotes  = "After you set up your notes"
	lockedAfterFolder = "After you show a folder"
)

// buildHQFix is the one button that opens the HQ lock.
func buildHQFix() *LockedAction {
	return &LockedAction{Kind: LockedActionHQCard, Label: "Build My HQ"}
}

// PersonalAssistantGraph returns the personal-assistant cohort's graph: the
// Quests list's "Things to try" section.
//
// One tier holds every first, in list order, so no quest waits on another's
// tier: a first is locked only by what it really needs (FR4), the hire, the
// HQ, the notes folder or a shown folder. Every other quest is retired from
// presentation, but still detects and records real actions and backfill,
// preserving existing installs' history.
//
// Two built-in quests are dropped from this graph only. Plan my first day is
// now one branch of Connect one source, and Create your first workspace is
// what Show your assistant a folder does. Their persisted completions stay
// harmlessly in place. BuiltinGraph is unchanged for any non-cohort caller.
func PersonalAssistantGraph() Graph {
	builtin := map[string]Quest{}
	for _, q := range BuiltinQuests() {
		builtin[q.ID] = q
	}
	retier := func(id string, tier int) Quest {
		q := builtin[id]
		q.Tier = tier
		q.Retired = true
		return q
	}

	// Only the tier and destination change. Completion still comes from a real
	// designation, never from opening the quest.
	buildHQ := retier(BuildHQQuestID, 1)
	buildHQ.ActionURL = GuidedBuildHQActionURL
	buildHQ.Why = "Give your assistant a home base — where it prepares your daily brief, tracks follow-ups, and helps you resume work."
	buildHQ.Featured, buildHQ.Order = false, 0
	buildHQ.LockedUntil = MeetAssistantQuestID

	quests := []Quest{
		{
			ID: MeetAssistantQuestID, Tier: 1, Featured: true, Order: 1, Optional: false,
			Section:     SectionFirsts,
			Title:       "Meet your assistant",
			Why:         "Your assistant is the one agent that owns your ongoing work. Make them yours.",
			ActionURL:   MeetAssistantActionURL,
			ActionLabel: "Start",
			// Live, the hire handler completes it once per durable hire or repair.
			// Here, any relationship that owns a hired profile grandfathers it.
			Satisfied: func(s Snapshot) bool { return s.AssistantHired },
		},
		buildHQ,
		{
			ID: SecondBrainQuestID, Tier: 1, Featured: true, Order: 2, Optional: true,
			Section: SectionFirsts,
			// Someone who said they keep no notes is not asked again (FR5).
			Applies: notesApply,
			// The notes are read into the HQ, so the HQ comes first.
			LockedUntil:  BuildHQQuestID,
			LockedReason: lockedAfterHQ,
			LockedAction: buildHQFix(),
			Title:        "Set up your notes",
			Why:          "Ori keeps what it learns, people, projects and your journal, in plain Markdown you own.",
			ActionURL:    SecondBrainActionURL,
			ActionLabel:  "Start",
			// Live, a connect completes it and "I don't keep notes" skips it,
			// both from server hooks. An install already connected is
			// grandfathered.
			Satisfied: func(s Snapshot) bool { return s.SecondBrainConnected },
			Resolve:   resolveSecondBrain,
		},
		{
			ID: ShowFolderQuestID, Tier: 1, Featured: true, Order: 3, Optional: true,
			Section: SectionFirsts,
			// Every folder path needs the user's HQ (the assistant keeps what it
			// learns there), and only a real build opens the lock: deferring the
			// HQ card with Not now leaves it. Building the HQ needs the hire, so
			// this also covers waiting for Meet your assistant.
			LockedUntil:  BuildHQQuestID,
			LockedReason: lockedAfterHQ,
			LockedAction: buildHQFix(),
			Title:        "Show your assistant a folder",
			Why:          "Point Ori at a folder and it will tell you what it can do with it.",
			ActionURL:    ShowFolderActionURL,
			ActionLabel:  "Start",
			// Live, a workspace created from the assistant's offer is observed
			// here (FR42); the folder attaching and a tidy complete it from
			// server hooks, as does the File Janitor wizard reaching ready.
			Match: IsFolderDigestWorkspaceCreated,
			// Grandfathered by the retired Tidy mission's completion, a ready
			// File Janitor, or a workspace that already has an outside folder
			// as its primary project directory (FR43). A merely skipped Tidy
			// leaves it open.
			Satisfied: func(s Snapshot) bool {
				return s.LegacyTidyCompleted || s.FileJanitorReady || s.LinkedProjectWorkspaces > 0
			},
		},
		{
			ID: FolderFirstLookQuestID, Tier: 1, Featured: true, Order: 4, Optional: true,
			Section: SectionFirsts,
			// Waits on the folder itself: there is nothing to look at before
			// one is shown. A skipped Show a folder keeps it locked.
			LockedUntil:  ShowFolderQuestID,
			LockedReason: lockedAfterFolder,
			Title:        "See what your assistant found",
			Why:          folderFirstLookWhy,
			// The static action is the fallback for a user with no folder
			// workspace yet (a tidy completes Show a folder without one):
			// showing a project folder is what seeds a first look.
			ActionURL:   ShowFolderActionURL,
			ActionLabel: "Show a folder",
			// No Match: the task-completed event does not say which task
			// finished, so the server checks the task and completes it.
			// Installs that already ran a first look are grandfathered.
			Satisfied: func(s Snapshot) bool { return s.FolderFirstTaskFinished },
			Resolve:   resolveFolderFirstLook,
		},
		{
			// Every branch feeds the Daily Brief in the HQ, and the plan branch
			// opens only for an assistant whose HQ is built.
			ID: ConnectSourceQuestID, Tier: 1, Featured: true, Order: 5, Optional: true,
			Section:      SectionFirsts,
			LockedUntil:  BuildHQQuestID,
			LockedReason: lockedAfterHQ,
			LockedAction: buildHQFix(),
			// The static copy is the plan branch, the fallback for every focus.
			Title:       "Plan my first day",
			Why:         "Give your assistant today's priorities and commitments so it can prepare a useful Daily Brief.",
			ActionURL:   PlanFirstDayActionURL,
			ActionLabel: "Start",
			// Any branch completes it, not only the one the card offers (FR14).
			// Live, a project workspace is observed here; email, calendar, and the
			// first-day plan complete it from server hooks.
			Match: IsProjectWorkspaceCreated,
			Satisfied: func(s Snapshot) bool {
				return s.FirstAssignmentCompleted || s.LegacyFirstDayCompleted ||
					s.EmailOpsReady || s.CalendarReady || s.ProjectWorkspaces > 0
			},
			Resolve: resolveConnectSource,
		},
		{
			ID: FirstBriefQuestID, Tier: 1, Featured: true, Order: 6, Optional: true,
			Section: SectionFirsts,
			// The brief is read in the HQ's Daily Brief station.
			LockedUntil:  BuildHQQuestID,
			LockedReason: lockedAfterHQ,
			LockedAction: buildHQFix(),
			Title:        "Read your first Daily Brief",
			Why:          firstBriefWhy,
			// The static link is the fallback for a user with no Personal HQ:
			// the assistant drawer, where building one starts. With an HQ,
			// Resolve points the button at the Daily Brief station.
			ActionURL:   FirstBriefFallbackURL,
			ActionLabel: "Open Daily Brief",
			// Live, the station's panel showing a brief completes it. This is
			// the startup rule: an install that already has a brief is done.
			Satisfied: func(s Snapshot) bool { return s.HasBriefRevision },
			Resolve:   resolveFirstBrief,
		},
		{
			// The second brain's first week. All three are optional and wait for the
			// notes folder. They cannot apply after a declined ask, or to a vault
			// the user connected, which Ori never writes to (FR5).
			ID: CaptureFirstNoteQuestID, Tier: 1, Featured: true, Order: 7, Optional: true,
			Section:      SectionFirsts,
			Applies:      notesWritableApply,
			LockedUntil:  SecondBrainQuestID,
			LockedReason: lockedAfterNotes,
			Title:        "Capture your first note",
			Why:          "Tell your assistant something to remember and it lands in your Inbox, a note you can open in Obsidian.",
			ActionURL:    SecondBrainActionURL,
			ActionLabel:  "Capture a note",
			Satisfied:    func(s Snapshot) bool { return s.SecondBrainCaptured },
		},
		{
			ID: SaveFirstJournalQuestID, Tier: 1, Featured: true, Order: 8, Optional: true,
			Section:      SectionFirsts,
			Applies:      notesWritableApply,
			LockedUntil:  SecondBrainQuestID,
			LockedReason: lockedAfterNotes,
			Title:        "Save your first Journal",
			Why:          "A saved Journal is copied to today's note in your notes folder.",
			ActionURL:    FirstBriefFallbackURL,
			ActionLabel:  "Open Today",
			Satisfied:    func(s Snapshot) bool { return s.SecondBrainJournaled },
		},
		{
			ID: GiveProjectQuestID, Tier: 1, Featured: true, Order: 9, Optional: true,
			Section:      SectionFirsts,
			Applies:      notesWritableApply,
			LockedUntil:  SecondBrainQuestID,
			LockedReason: lockedAfterNotes,
			Title:        "Give Ori a project",
			Why:          "A workspace, or the project you tell Ori about, becomes a note in Projects that you can turn into a workspace.",
			ActionURL:    SecondBrainProjectActionURL,
			ActionLabel:  "Tell Ori your project",
			Satisfied:    func(s Snapshot) bool { return s.SecondBrainProject },
		},
		{
			// Runs inside the HQ's Quests panel, so it waits for the HQ; from Home
			// its link opens the HQ with the panel on the scan (FR13). No Satisfied:
			// nothing on record says a review was ever saved before this quest.
			ID: ScanRecentAppsQuestID, Tier: 1, Featured: true, Order: 10, Optional: true,
			Section:      SectionFirsts,
			Applies:      func(ctx MissionContext) bool { return !ctx.RecentAppsUnavailable },
			LockedUntil:  BuildHQQuestID,
			LockedReason: lockedAfterHQ,
			LockedAction: buildHQFix(),
			Title:        "Scan recent apps",
			Why:          "Ori lists the apps you used this week on this computer, and you choose which to keep in your profile.",
			ActionLabel:  "Start",
			Resolve: func(ctx MissionContext) MissionPresentation {
				return MissionPresentation{ActionURL: hqQuestsLink(ctx, HQQuestsPathApps)}
			},
		},
		{
			ID: AddWeatherQuestID, Tier: 1, Featured: true, Order: 11, Optional: true,
			Section:      SectionFirsts,
			Applies:      func(ctx MissionContext) bool { return !ctx.WeatherUnavailable },
			LockedUntil:  BuildHQQuestID,
			LockedReason: lockedAfterHQ,
			LockedAction: buildHQFix(),
			Title:        "Add weather to your Daily Brief",
			Why:          "A daily forecast, or a heads-up when rain is due while you're out.",
			ActionLabel:  "Start",
			// An install whose brief already has weather is grandfathered.
			Satisfied: func(s Snapshot) bool { return s.BriefWeatherOn },
			Resolve: func(ctx MissionContext) MissionPresentation {
				return MissionPresentation{ActionURL: hqQuestsLink(ctx, HQQuestsPathWeather)}
			},
		},
		// This week (quests-this-week FR30-FR38): each can be finished once a
		// week, pays once that week, and is open again on Monday. Each is shown
		// only to someone who can do it (FR38). Order follows the mockup.
		{
			// Counted where the Daily Brief panel reports a brief shown, by the
			// day the brief is for. The brief is read in the HQ, so it needs one.
			ID: ReadThreeBriefsQuestID, Order: 1, Weekly: &WeeklyGoal{Target: 3},
			Applies:     func(ctx MissionContext) bool { return strings.TrimSpace(ctx.DailyBriefURL) != "" },
			Title:       "Read three Daily Briefs",
			Why:         "Three different days' briefs, read in your HQ this week.",
			ActionLabel: "Open Daily Brief",
			Resolve: func(ctx MissionContext) MissionPresentation {
				return MissionPresentation{ActionURL: strings.TrimSpace(ctx.DailyBriefURL)}
			},
		},
		{
			// Counted where the economy pays a hand-run ticket's Craft: the
			// server records each such ticket here, and a Farm's run is not one.
			ID: FinishTwoTicketsQuestID, Order: 2, Weekly: &WeeklyGoal{Target: 2},
			Applies: func(ctx MissionContext) bool { return ctx.CanRunTickets },
			Title:   "Finish two tickets",
			Why:     "Two different tickets you start yourself, finished this week. A Farm's runs do not count.",
		},
		{
			// Counted where opening a Farm's result collects its Harvest: only a
			// result with something new to collect is a review.
			ID: ReviewFarmResultsQuestID, Order: 3, Weekly: &WeeklyGoal{Target: 1},
			Applies:     func(ctx MissionContext) bool { return ctx.HasFarm },
			Title:       "Review a Farm's results",
			Why:         "Open a Farm's new results this week.",
			ActionLabel: "Open results",
			Resolve: func(ctx MissionContext) MissionPresentation {
				return MissionPresentation{ActionURL: strings.TrimSpace(ctx.FarmResultURL)}
			},
		},
		// Milestones (quests-milestones FR40-FR45): reached once and kept, each
		// paying once. Finish 10 tickets counts what Ori already records.
		finishTenTickets(),
		// Retired objectives sit on tier 3 or later, so they never affect the
		// visible tier.
		retier("t1-first-message", 3),
		retier("t1-personalize", 3),
		retier("t2-create-note", 3),
		retier("t2-run-task", 3),
	}
	// The later tiers' objectives that Ori still records are milestones now
	// (quests-milestones FR43), under their own IDs, so a completion recorded
	// before shows reached and is never paid for the past (D14). The rest stay
	// retired: they record, but are not shown.
	milestoneOrder := map[string]int{}
	for i, id := range RecordedMilestoneIDs() {
		milestoneOrder[id] = i + 2 // after Finish 10 tickets
	}
	for _, q := range BuiltinQuests() {
		if q.Tier < 3 {
			continue
		}
		if order, ok := milestoneOrder[q.ID]; ok {
			q.Milestone = &MilestoneGoal{}
			q.Section = SectionMilestones
			q.Order = order
			if q.ID == SecondAgentQuestID {
				// A team, not a count of agent profiles: the assistant and a
				// workspace's own manager are agents too, and a fresh profile
				// has those without adding anyone.
				q.Why = "Two agents in one workspace, so each brings its own strengths."
				q.Satisfied = func(s Snapshot) bool { return s.TeamWorkspaces > 0 }
			}
		} else {
			q.Retired = true
		}
		quests = append(quests, q)
	}

	names := builtinTierNames()
	names[1] = "Things to try"
	return Graph{Quests: quests, TierNames: names, TotalTiers: 1}
}

// resolveSecondBrain names the vault Ori found on the mission card (FR34).
func resolveSecondBrain(ctx MissionContext) MissionPresentation {
	if vault := strings.TrimSpace(ctx.SecondBrainVault); vault != "" {
		return MissionPresentation{Hint: "Found: " + vault}
	}
	return MissionPresentation{}
}

// folderFirstLookWhy is Mission 03's static why line.
const folderFirstLookWhy = "Your assistant takes one read-only look at the folder and reports back. This is where you see what it can do."

// resolveFolderFirstLook presents Mission 03 from where the first look of the
// user's latest folder workspace stands. It never starts anything: Start first
// look is a click, because that is when model tokens are spent.
func resolveFolderFirstLook(ctx MissionContext) MissionPresentation {
	task := ctx.FolderFirstTask
	name := strings.TrimSpace(task.WorkspaceName)
	route := strings.TrimSpace(task.WorkspaceRoute)
	if name == "" || route == "" {
		// No folder workspace to point at. The quest's static copy offers the
		// chooser, since a project folder is what seeds a first look.
		return MissionPresentation{Hint: "Show it a project folder to start."}
	}
	open := MissionPresentation{ActionURL: route, ActionLabel: "Open " + name}
	if task.Assessment {
		if presentation, handled := resolveAssessment(task, open); handled {
			return presentation
		}
	}
	switch task.State {
	case MissionFirstTaskSeeded:
		if task.CanStart {
			return MissionPresentation{
				ActionURL:   FolderFirstLookActionURL,
				ActionLabel: "Start first look",
				Hint:        "Spends model tokens for one read-only look at the folder.",
			}
		}
		open.Why = strings.TrimSpace(task.Blocked)
		if url := strings.TrimSpace(task.BlockedURL); url != "" {
			open.ActionURL = url
			open.ActionLabel = strings.TrimSpace(task.BlockedLabel)
		}
		return open
	case MissionFirstTaskWaiting:
		// The agent asked something mid-look. The question is answered in the
		// workspace, so that is where the card sends the user.
		open.Why = strings.TrimSpace(task.Blocked)
		return open
	case MissionFirstTaskRunning:
		folder := strings.TrimSpace(task.FolderName)
		if folder == "" {
			folder = name
		}
		open.Why = "Working on " + folder + "…"
		open.InProgress = true
		return open
	case MissionFirstTaskFailed:
		return MissionPresentation{
			Why:         "The first look did not finish. Try again.",
			ActionURL:   FolderFirstLookActionURL,
			ActionLabel: "Try again",
		}
	case MissionFirstTaskFinished:
		// Reached only while the mission is open with a finished look behind
		// it (after Reset Getting Started). Another folder is what completes
		// it again.
		return MissionPresentation{
			Why:         "Your assistant already looked at " + name + ". Show it another folder to see what it finds there.",
			ActionLabel: "Show another folder",
		}
	default:
		return MissionPresentation{Hint: "Show it a project folder to start."}
	}
}

// resolveAssessment words Mission 03 for a software project's assessment where
// it differs from any other first look: what the start is called and costs,
// what it is doing while it runs, and what a run that did not finish needs.
// Such a run is tried again only when nothing has to be repaired first;
// otherwise the card points at the repair. handled is false for the states
// that read the same for every first look.
func resolveAssessment(task MissionFirstTask, open MissionPresentation) (MissionPresentation, bool) {
	repair := func() MissionPresentation {
		open.Why = strings.TrimSpace(task.Blocked)
		if url := strings.TrimSpace(task.BlockedURL); url != "" && strings.TrimSpace(task.BlockedLabel) != "" {
			open.ActionURL, open.ActionLabel = url, strings.TrimSpace(task.BlockedLabel)
		}
		return open
	}
	switch task.State {
	case MissionFirstTaskSeeded:
		if task.CanStart {
			return MissionPresentation{
				ActionURL:   FolderFirstLookActionURL,
				ActionLabel: "Start assessment",
				Hint:        "Spends model tokens once. The model gets what Ori read and no tools; nothing in the project is run or changed.",
			}, true
		}
		return repair(), true
	case MissionFirstTaskRunning:
		folder := strings.TrimSpace(task.FolderName)
		if folder == "" {
			folder = strings.TrimSpace(task.WorkspaceName)
		}
		open.Why = "Assessing " + folder + "… nothing is being run."
		open.InProgress = true
		return open, true
	case MissionFirstTaskFailed:
		if !task.CanRetry {
			return repair(), true
		}
		why := strings.TrimSpace(task.Blocked)
		if why == "" {
			why = "The assessment did not finish. Try again."
		}
		return MissionPresentation{Why: why, ActionURL: FolderFirstLookActionURL, ActionLabel: "Try again"}, true
	}
	return MissionPresentation{}, false
}

// firstBriefWhy is Mission 05's static why line.
const firstBriefWhy = "Ori pulls your priorities, follow-ups, and anything you connected into one morning brief."

// FirstBriefFallbackURL is where Mission 05's button goes when there is no
// Personal HQ, and so no Daily Brief station to open: the assistant drawer on
// Home, which is where building the HQ starts.
const FirstBriefFallbackURL = "/?panel=today"

// resolveFirstBrief points the button at the Daily Brief station in My HQ,
// where the brief is read, and tells a user with no model that one is needed
// before a brief can be generated (PRD FR21). The mission stays optional, so
// this never locks the next tier.
func resolveFirstBrief(ctx MissionContext) MissionPresentation {
	presentation := MissionPresentation{ActionURL: strings.TrimSpace(ctx.DailyBriefURL)}
	if !ctx.ModelConfigured {
		presentation.Hint = "Add a model in Settings to generate one."
	}
	return presentation
}

// ConnectSourceBranch is the destination Mission 04 offers a user.
type ConnectSourceBranch string

// The Mission 04 branches, in priority order.
const (
	BranchEmail    ConnectSourceBranch = "email"
	BranchCalendar ConnectSourceBranch = "calendar"
	BranchProject  ConnectSourceBranch = "project"
	BranchPlan     ConnectSourceBranch = "plan"
)

// CalendarOpsCreateURL opens the unified creator with Calendar Ops preselected.
const CalendarOpsCreateURL = "/?create=1&blueprint=calendar-ops"

// ProjectWorkspaceCreateURL opens the unified creator on its blueprint step.
const ProjectWorkspaceCreateURL = "/?create=1"

// ChooseConnectSourceBranch picks Mission 04's destination from the focus
// areas chosen at hire (PRD FR13). When several match, the source the user
// asked for help with and that brings the most outside signal wins: email,
// then calendar, then a project workspace. Everything else, including
// "something else" and no focus at all, plans the first day.
//
// Any branch completes the mission; this only decides which one the card
// offers.
func ChooseConnectSourceBranch(focus []string) ConnectSourceBranch {
	has := map[string]bool{}
	for _, value := range focus {
		has[strings.TrimSpace(value)] = true
	}
	switch {
	case has["help_with_email"]:
		return BranchEmail
	case has["prepare_for_meetings"]:
		return BranchCalendar
	case has["keep_projects_moving"]:
		return BranchProject
	default:
		return BranchPlan
	}
}

// resolveConnectSource presents Mission 04 as the branch the hire's focus
// chose. The plan branch is the quest's static copy, so it changes nothing.
func resolveConnectSource(ctx MissionContext) MissionPresentation {
	switch ChooseConnectSourceBranch(ctx.FocusAreas) {
	case BranchEmail:
		url := strings.TrimSpace(ctx.EmailQuestURL)
		if url == "" {
			// No guided email setup is wired: offer the plan rather than a dead link.
			return MissionPresentation{}
		}
		presentation := MissionPresentation{
			Title:       "Set up email",
			Why:         "So your brief can show what is waiting on you.",
			ActionURL:   url,
			ActionLabel: "Start",
		}
		if ctx.EmailQuestStarted {
			presentation.ActionLabel = "Resume"
			presentation.InProgress = true
		}
		return presentation
	case BranchCalendar:
		url := strings.TrimSpace(ctx.CalendarConnectURL)
		if url == "" {
			url = CalendarOpsCreateURL
		}
		return MissionPresentation{
			Title:       "Connect your calendar",
			Why:         "So your brief can prepare you for today's meetings.",
			ActionURL:   url,
			ActionLabel: "Start",
		}
	case BranchProject:
		// Starting a project workspace is what Show your assistant a folder
		// does now, so this branch presents the plan and still completes from
		// a project workspace (FR41).
		return MissionPresentation{}
	default:
		return MissionPresentation{}
	}
}

// starterTemplateIDs are the blueprints that are not a "project workspace" for
// Mission 04: Personal HQ and the other starter destinations.
var starterTemplateIDs = map[string]bool{
	"personal-ops":      true,
	"file-janitor":      true,
	"downloads-janitor": true,
	"email-ops":         true,
	"calendar-ops":      true,
}

// IsProjectWorkspaceCreated reports whether a workspace.created event is the
// project branch of Mission 04: a workspace (not a group) from the unified
// creator whose blueprint is blank or not a starter one. An event without a
// template_id key came from another producer and never counts.
func IsProjectWorkspaceCreated(ev ws.Event) bool {
	if ev.Type != ws.EventWorkspaceCreated || ev.Data == nil {
		return false
	}
	raw, present := ev.Data["template_id"]
	if !present {
		return false
	}
	templateID, isString := raw.(string)
	if !isString || starterTemplateIDs[strings.TrimSpace(templateID)] {
		return false
	}
	return dataString(ev, "kind") != "group"
}

// FolderDigestEntryPoint is the entry_point a workspace.created event carries
// when the workspace was created from the assistant's folder offer: the
// creator tags it only for a create that named an offer.
const FolderDigestEntryPoint = "folder_digest"

// IsFolderDigestWorkspaceCreated reports whether a workspace.created event is
// a workspace the user set up from the assistant's folder offer (FR42).
func IsFolderDigestWorkspaceCreated(ev ws.Event) bool {
	return ev.Type == ws.EventWorkspaceCreated && ev.Data != nil &&
		dataString(ev, "entry_point") == FolderDigestEntryPoint
}

// IsStarterTemplateID reports whether a template ID is one of the starter
// destinations that do not count as a project workspace.
func IsStarterTemplateID(templateID string) bool {
	return starterTemplateIDs[strings.TrimSpace(templateID)]
}

// BuiltinQuests returns the ordered built-in quest graph. The slice is freshly
// built on each call so callers can't mutate shared state.
//
// Some Match hooks are intentionally nil where the triggering action does not
// yet emit an event; those emissions are added in a follow-up group, at which
// point the Match is wired here. Backfill (Satisfied) still grandfathers those
// quests for existing installs in the meantime.
func BuiltinQuests() []Quest {
	return []Quest{
		// ---- Tier 1 — First Contact ----
		{
			ID: "t1-first-message", Tier: 1,
			// Any message counts: to your Personal Assistant, or to a
			// workspace's own manager.
			Title: "Send your first request",
			Why:   "Ask your assistant, or a workspace's manager, for something — it's the fastest way to see what Ori can do.",
			Match: onEvent(ws.EventMessageSent),
			// Any workspace implies the app has been used; grandfather first contact.
			Satisfied: func(s Snapshot) bool { return s.ChatMessages > 0 || s.Workspaces > 0 },
		},
		{
			ID: "t1-personalize", Tier: 1,
			Title: "Personalize Ori",
			Why:   "Tell Ori your interests and work style so it tailors its help to you.",
			// Filling out the profile is not an event; completed live by a direct
			// Complete call from the personalize handler and here via backfill.
			Satisfied:   func(s Snapshot) bool { return s.Personalized },
			ActionURL:   "/profile#personalization",
			ActionLabel: "Personalize on your Profile page",
		},

		// ---- Tier 2 — Establish a Base ----
		{
			ID: "t2-create-workspace", Tier: 2,
			Title:       "Create your first workspace",
			Why:         "A workspace is home base — where your projects, notes, and agents live.",
			Match:       onEvent(ws.EventWorkspaceCreated),
			Satisfied:   func(s Snapshot) bool { return s.Workspaces > 0 },
			ActionURL:   "/?create=1",
			ActionLabel: "Create a workspace",
		},
		{
			ID: "t2-build-hq", Tier: 2,
			Title:     "Build My HQ",
			Why:       "Give Ori a home base — a place to prepare your daily brief, track follow-ups, and help you resume work.",
			Optional:  true,
			Satisfied: func(s Snapshot) bool { return s.HasPersonalHQ },
			// Build My HQ is featured from the Home progression panel even before
			// Tier 2 unlocks. Route to the Map's unbuilt HQ landmark so setup stays
			// grounded in the user's actual workspace landscape.
			ActionURL:   "/?focus=personal-hq",
			ActionLabel: "Build My HQ",
		},
		{
			ID: "t2-create-note", Tier: 2,
			Title:     "Write a note",
			Why:       "Capture a thought or a plan — Ori can read and build on your notes.",
			Match:     onEvent(ws.EventNoteCreated),
			Satisfied: func(s Snapshot) bool { return s.Notes > 0 },
		},
		{
			ID: "t2-run-task", Tier: 2,
			Title:     ws.LabelRunYourFirstTicket,
			Why:       "Hand Ori a ticket and watch it work — this is where the real value starts.",
			Match:     onEvent(ws.EventTaskStarted),
			Satisfied: func(s Snapshot) bool { return s.TasksStarted > 0 },
		},

		// ---- Tier 3 — Recruit ----
		{
			ID: "t3-second-agent", Tier: 3,
			Title:     "Add a second agent",
			Why:       "Different agents bring different strengths — build a team, not a soloist.",
			Match:     onEvent(ws.EventAgentJoined),
			Satisfied: func(s Snapshot) bool { return s.Agents >= 2 },
		},
		{
			ID: "t3-delegate", Tier: 3,
			Title: ws.LabelGiveAnAgentATicket,
			Why:   "Delegation is where Ori starts saving you real time.",
			// A ticket assigned to an agent. A ticket created with its agent is
			// observed by the server, which reads the ticket (quests-milestones).
			Match: func(ev ws.Event) bool {
				return ev.Type == ws.EventTaskAssigned || isTicketAssigned(ev)
			},
			Satisfied: func(s Snapshot) bool { return s.AgentTasksDone > 0 },
		},
		{
			ID: "t3-agent-task-done", Tier: 3,
			Title: "See an agent finish a ticket",
			Why:   "Close the loop — an agent completing work on its own is the core moment.",
			Match: func(ev ws.Event) bool {
				return ev.Type == ws.EventTaskCompleted && dataString(ev, "agent") != ""
			},
			Satisfied: func(s Snapshot) bool { return s.AgentTasksDone > 0 },
		},

		// ---- Tier 4 — Equip ----
		{
			ID: "t4-enable-skill", Tier: 4,
			Title:     "Enable a skill",
			Why:       "Skills teach an agent a reusable capability — equip one to level it up.",
			Match:     onWorkspaceAction("skill_binding_created"),
			Satisfied: func(s Snapshot) bool { return s.SkillsBound > 0 },
		},
		{
			ID: "t4-connect-mcp", Tier: 4,
			Title:     "Connect an MCP server",
			Why:       "MCP servers give agents real tools — files, APIs, apps on your machine.",
			Match:     onWorkspaceAction("mcp_binding_created"),
			Satisfied: func(s Snapshot) bool { return s.MCPServers > 0 },
		},
		{
			ID: "t4-tool-task", Tier: 4,
			Title: "Run a ticket that uses a tool",
			Why:   "Put the new capability to work in an actual ticket.",
			Match: onEvent(ws.EventTaskToolCall),
		},

		// ---- Tier 5 — Automate ----
		{
			ID: "t5-create-trigger", Tier: 5,
			Title: "Set up a trigger or schedule",
			Why:   "Let Ori act on its own — on a schedule or when something happens.",
			// A schedule turned on for a ticket. A ticket created with one is
			// observed by the server, which reads the ticket (quests-milestones).
			Match:     isTicketScheduleEnabled,
			Satisfied: func(s Snapshot) bool { return s.Triggers > 0 || s.ScheduledTasks > 0 },
		},
		{
			ID: "t5-unattended-run", Tier: 5,
			Title: "Get your first unattended result",
			Why:   "This is autonomy: work that happens without you kicking it off.",
			Match: onEvent(ws.EventScheduledTaskTriggered),
		},

		// ---- Tier 6 — Command ----
		{
			ID: "t6-orchestrate", Tier: 6,
			Title: "Run a multi-agent orchestration",
			Why:   "Coordinate several agents on one goal — the deep end of what Ori does.",
			// The planner choosing a multi-agent run, or a coordinator handing
			// part of a ticket to another agent (quests-milestones).
			Match: func(ev ws.Event) bool {
				return onEvent(ws.EventWorkflowStarted, ws.EventDelegationStarted)(ev) || isMultiAgentRun(ev)
			},
			Satisfied: func(s Snapshot) bool { return s.OrchestrationRuns > 0 },
		},
		{
			ID: "t6-memory", Tier: 6,
			Title: "Write to workspace memory",
			Why:   "Give Ori lasting context it carries across every run in the workspace.",
			// An agent's memory write in a ticket run. An entry saved in the
			// Memory station is observed by the server (quests-milestones).
			Match:     isMemoryWritten,
			Satisfied: func(s Snapshot) bool { return s.MemoryWrites > 0 },
		},
	}
}
