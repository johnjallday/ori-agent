package server

import (
	"context"
	"path/filepath"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/internal/dailybriefhttp"
	"github.com/johnjallday/ori-agent/internal/economy"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/progression"
	"github.com/johnjallday/ori-agent/internal/progressionhttp"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/secondbrain"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// initializeProgression wires the onboarding quest-log: it builds the engine
// (persisting through the onboarding manager), subscribes it to the event bus,
// and connects the hooks whose owners already exist in Phase 19 (personalize
// and Personal HQ designation).
//
// The personal assistant, its first-assignment handler, the setup journey,
// and the Daily Brief are built later, in initializeDailyBrief (Phase 22.6).
// Everything that reads or hooks them, including the one-time backfill, runs
// in completeProgressionWiring after that phase. Wiring them here bound nil:
// the first-day hook and its reconcile were silently never installed on a
// real server.
func (b *ServerBuilder) initializeProgression() {
	if b.onboardingMgr == nil || b.eventBus == nil {
		return
	}

	engine := progression.New(
		b.onboardingMgr,
		progression.WithGraph(progression.PersonalAssistantGraph()),
		// The week a weekly quest counts in is read from this clock, in its time
		// zone: this computer's (quests-this-week FR30).
		progression.WithClock(b.progressionNow),
		// The starter missions resolve their card from per-user state read at
		// status time (focus areas, File Janitor setup, email setup, model).
		progression.WithMissionContext(b.starterMissionContext),
		// What each quest pays, for the quest log to display: a first once, a
		// weekly quest once a week. The amounts live in the economy's own
		// tuning file; progression only renders them.
		progression.WithRewards(economy.QuestCraft),
		// A weekly quest pays when an act brings it to its target for the week
		// (quests-this-week FR30). The economy pays once per quest and week, so
		// the engine may call this again for the same week without paying
		// twice. Read late for the same reason as the economy below.
		progression.WithOnWeeklyEarned(func(q progression.Quest, week progression.Week) {
			if awarded, ok := b.economyService.AwardWeeklyQuestCraft(context.Background(), q.ID, week.Key); ok {
				logger.Info("Weekly quest reward paid", logger.Fields{"quest": q.ID, "week": week.Key, "craft": awarded})
			}
		}),
		progression.WithOnComplete(func(q progression.Quest) {
			logger.Info("Onboarding quest completed", logger.Fields{"quest": q.ID, "tier": q.Tier})
			// The early quests pay Craft, which is what makes the City Economy
			// reachable on a fresh install (city-economy Group 7).
			//
			// b.economyService is read HERE rather than captured, because the
			// economy is initialized after this function runs — capturing it now
			// would bind a nil forever. A quest completes long after the build,
			// so by then it is set, and a nil is a safe no-op besides.
			//
			// This fires only for a LIVE completion: the engine's Backfill marks
			// existing state complete without calling back, so an established
			// install is never paid twice for history the economy's own backfill
			// already counted.
			if awarded, ok := b.economyService.AwardQuestCraft(context.Background(), q.ID); ok {
				logger.Info("Quest reward paid", logger.Fields{"quest": q.ID, "craft": awarded})
				// A milestone's row says what reaching it paid (quests-milestones).
				if q.Milestone != nil {
					b.milestoneEarned.record(q.ID, awarded)
				}
			}
		}),
	)
	b.progressionEngine = engine

	// Live detection: forward every event to the engine. Publish already
	// delivers on its own goroutine, so this never blocks producers.
	b.eventBus.Subscribe(func(ev workspace.Event) {
		engine.HandleEvent(ev)
	}, nil)

	// Finish two tickets counts each ticket the person ran by hand, by the rule
	// the economy pays that ticket's Craft by, so a Farm's run never counts
	// (quests-this-week FR37). The ticket is the act: finishing it again this
	// week counts nothing more (FR33).
	b.eventBus.SubscribeToEventType(workspace.EventTaskCompleted, func(ev workspace.Event) {
		countHandRunTicket(engine, ev)
	})

	// Filling out the profile is not an event; complete the quest directly.
	if b.smartOnboardingHandler != nil {
		b.smartOnboardingHandler.SetOnPersonalized(func() {
			engine.Complete("t1-personalize")
		})
	}

	// A workspace becoming the user's Personal HQ is not an event either;
	// this fires for both Build My HQ (a new workspace) and designating an
	// existing workspace (PRD FR48/FR49), so t2-build-hq completes either
	// way without replaying unrelated quests.
	//
	// Designation is the ONLY thing that completes this quest. Hiring, creating
	// the assistant profile, opening the guided quest, selecting the reserved
	// site, and opening the build form all deliberately leave it open.
	if b.personalHQService != nil {
		b.personalHQService.SetOnDesignated(func(ctx context.Context, userID, workspaceID string) {
			engine.Complete(progression.BuildHQQuestID)
		})
	}

	b.progressionHandler = progressionhttp.NewHandler(engine)
}

// countHandRunTicket records a finished ticket toward Finish two tickets when
// the person ran it by hand, and reports whether it was a new act this week.
func countHandRunTicket(engine *progression.Engine, ev workspace.Event) bool {
	taskID, ok := economy.HandRunTicket(ev)
	return ok && engine.RecordWeeklyAct(progression.FinishTwoTicketsQuestID, taskID)
}

// countBriefRead records a brief shown in the HQ's Daily Brief panel toward
// Read three Daily Briefs. The act is the brief, named by its HQ and the day it
// is for, so reading one day's brief again counts nothing more (FR33).
func countBriefRead(engine *progression.Engine, seen dailybriefhttp.BriefSeen) bool {
	day := strings.TrimSpace(seen.LocalDate)
	if day == "" {
		day = strings.TrimSpace(seen.RevisionID)
	}
	if day == "" {
		return false
	}
	return engine.RecordWeeklyAct(progression.ReadThreeBriefsQuestID, strings.TrimSpace(seen.WorkspaceID)+"/"+day)
}

// countFarmReview records a Farm's new results opened toward Review a Farm's
// results. Each collection is its own review: what it collected cannot be
// collected again.
func countFarmReview(engine *progression.Engine, taskID string, at time.Time) bool {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return false
	}
	return engine.RecordWeeklyAct(progression.ReviewFarmResultsQuestID, taskID+"@"+at.UTC().Format(time.RFC3339Nano))
}

// starterMissionsReconcileKey names the one-time grandfathering pass for the
// starter missions. Never change it: a new key re-runs the pass.
const starterMissionsReconcileKey = "starter-missions-v1"

// meetAssistantReconcileKey names the one-time grandfathering pass for Meet
// your assistant. Never change it: a new key re-runs the pass.
const meetAssistantReconcileKey = "meet-assistant-v1"

// showFolderReconcileKey names the one-time grandfathering pass for Show your
// assistant a folder (FR43). Never change it: a new key re-runs the pass.
const showFolderReconcileKey = "show-folder-v1"

// folderFirstLookReconcileKey names the one-time grandfathering pass for See
// what your assistant found. Never change it: a new key re-runs the pass.
const folderFirstLookReconcileKey = "folder-first-look-v1"

// secondBrainFirstWeekReconcileKey names the one-time grandfathering pass for
// the second brain's first-week missions. Never change it: a new key re-runs the
// pass.
const secondBrainFirstWeekReconcileKey = "second-brain-first-week-v1"

// briefWeatherReconcileKey names the one-time grandfathering pass for Add
// weather to your Daily Brief (quests-one-list FR9). Never change it: a new key
// re-runs the pass.
const briefWeatherReconcileKey = "brief-weather-v1"

// milestonesReconcileKey names the one-time pass that marks the milestones an
// install had already reached when they started paying (quests-milestones
// D14). Never change it: a new key re-runs the pass.
const milestonesReconcileKey = "milestones-v1"

// recompleteBuiltHQ marks the hidden Build My HQ quest done while the local
// user has a valid Personal HQ. Reset Getting Started clears it, and a
// designation that already happened will not happen again, so without this
// every quest that waits on the HQ would stay locked behind "Build My HQ"
// for someone who has one (quests-one-list FR4, FR28). Idempotent; the quest
// is retired from the list and pays nothing.
func (b *ServerBuilder) recompleteBuiltHQ(ctx context.Context, engine *progression.Engine) {
	if engine == nil || b.personalHQService == nil {
		return
	}
	if status, err := b.personalHQService.Status(ctx, userprofile.LocalUserID); err == nil && status.Valid {
		engine.Complete(progression.BuildHQQuestID)
	}
}

// hqBriefWeather reads the Personal HQ brief's weather choice, or nil when
// there is no HQ or it cannot be read.
func (b *ServerBuilder) hqBriefWeather(ctx context.Context) *dailybrief.WeatherConfig {
	if b.dailyBriefService == nil || b.personalHQService == nil {
		return nil
	}
	status, err := b.personalHQService.Status(ctx, userprofile.LocalUserID)
	if err != nil || !status.Valid || status.WorkspaceID == "" {
		return nil
	}
	weather, err := b.dailyBriefService.GetWeather(ctx, status.WorkspaceID)
	if err != nil {
		return nil
	}
	return weather
}

// completeProgressionWiring installs the progression hooks whose owners are
// built in initializeDailyBrief, then runs the one-time backfill and the
// startup reconcile. Call it after that phase. Safe when progression was not
// initialized.
func (b *ServerBuilder) completeProgressionWiring() {
	engine := b.progressionEngine
	if engine == nil {
		return
	}

	// Meet your assistant (Mission 01) completes from the durable hire, never
	// from a browser claim: the request that made the hire durable, or a repair
	// that reconnected a hired assistant. Bound here, not in
	// initializeProgression, because the handler does not exist until 22.6.
	//
	// Connect one source (Mission 04) completes from ANY branch (PRD FR14).
	//
	// Plan: a first-assignment apply has its own atomic durability boundary.
	// Progression observes only the successful result.
	if b.personalAssistantHandler != nil {
		b.personalAssistantHandler.SetOnHired(func() {
			engine.Complete(progression.MeetAssistantQuestID)
		})
		b.personalAssistantHandler.SetOnFirstAssignmentCompleted(func() {
			engine.Complete(progression.ConnectSourceQuestID)
		})
	}
	// Email: the guided Email Ops setup first reaching ready.
	if b.setupJourneyService != nil {
		b.setupJourneyService.SetOnFirstReady(onEmailSetupFirstReady(engine))
	}
	// Calendar: a ready calendar binding on a Calendar Ops workspace, or a
	// saved connection to the calendars on this Mac (FR48). Project: the
	// engine's own Match on workspace.created.
	if b.eventBus != nil {
		b.eventBus.SubscribeToEventType(workspace.EventWorkspaceUpdated, func(ev workspace.Event) {
			if calendarBindingConnected(b.starterWorkspaces(), ev) {
				engine.Complete(progression.ConnectSourceQuestID)
			}
		})
	}
	if b.calendarOpsHandler != nil {
		b.calendarOpsHandler.SetOnMacConnected(func(string) {
			engine.Complete(progression.ConnectSourceQuestID)
		})
	}

	// Read your first Daily Brief (Mission 05): the Daily Brief panel in My HQ
	// showing a brief. Opening the assistant drawer no longer counts; the brief
	// is not displayed there. A hired assistant is still required, as it was
	// when Today was the trigger: a brief in an HQ with no assistant must not
	// complete a mission that is locked until the hire.
	//
	// The same report counts the brief toward Read three Daily Briefs, by the
	// day it is for, so one day's brief read again counts once
	// (quests-this-week FR33, FR37).
	if b.dailyBriefHandler != nil {
		b.dailyBriefHandler.SetOnBriefSeen(func(seen dailybriefhttp.BriefSeen) {
			if b.assistantHired() {
				engine.Complete(progression.FirstBriefQuestID)
			}
			countBriefRead(engine, seen)
		})
	}
	// Review a Farm's results: opening a Farm's result that collected new runs
	// (FR37). A result with nothing new to collect is not a review, and the
	// economy does not report it.
	if b.economyService != nil {
		b.economyService.SetOnHarvestBanked(func(_, taskID string, _ int) {
			b.weeklyFarms.forget()
			countFarmReview(engine, taskID, time.Now())
		})
	}
	// Set up your notes: a connected notes folder completes it, observed on the
	// server (FR8, FR34). "I don't keep notes" records nothing here: the notes
	// quests then cannot apply, which the mission context reads on every status
	// (starterMissionContext), so the list leaves them out rather than showing
	// them put off (quests-one-list FR5, FR6). The same read leaves out the
	// first-week quests for a vault the user connected, which Ori never writes to.
	if b.personalAssistantSecondBrain != nil {
		if b.personalAssistantToday != nil {
			b.personalAssistantToday.SetSecondBrainReader(b.personalAssistantSecondBrain)
		}
		b.personalAssistantSecondBrain.OnConnected(func(context.Context, string, secondbrain.Source) {
			engine.Complete(progression.SecondBrainQuestID)
		})
	}
	// Scan recent apps (quests-one-list FR11): the choice reviewed in the HQ's
	// Quests panel saved, "Save none" and a scan that found nothing included.
	if b.smartOnboardingHandler != nil {
		b.smartOnboardingHandler.SetOnRecentAppsReviewed(func() {
			engine.Complete(progression.ScanRecentAppsQuestID)
		})
	}
	// Add weather to your Daily Brief (FR12): weather turned on in the brief,
	// from the panel or the brief's settings. "Not now" on the invitation puts
	// the quest off (FR6). The brief service exists from initializeDailyBrief.
	if b.dailyBriefService != nil {
		b.dailyBriefService.SetOnWeatherEnabled(func(string) {
			engine.Complete(progression.AddWeatherQuestID)
		})
		b.dailyBriefService.SetOnWeatherInvitationDismissed(func(string) {
			if err := engine.Skip(progression.AddWeatherQuestID); err != nil {
				logger.Debug("Weather quest not put off", logger.Fields{"error": err.Error()})
			}
		})
	}
	if b.personalAssistantSecondBrain != nil {
		// The first-week missions complete from what Ori wrote, observed here.
		b.personalAssistantSecondBrain.OnWritten(func(_ context.Context, _ string, kinds map[string]int) {
			if kinds[secondbrain.NoteKindCapture] > 0 {
				engine.Complete(progression.CaptureFirstNoteQuestID)
			}
			if kinds[secondbrain.NoteKindJournal] > 0 {
				engine.Complete(progression.SaveFirstJournalQuestID)
			}
			if kinds[secondbrain.NoteKindProject] > 0 {
				engine.Complete(progression.GiveProjectQuestID)
			}
		})
	}
	// Show your assistant a folder (Mission 03): any accepted outcome — a
	// workspace linked to the folder or a tidy — completes it (FR42). The
	// File Janitor wizard reaching ready completes it too, via the setup
	// wizard hook.
	if b.personalAssistantFolderDigest != nil {
		if b.personalAssistantToday != nil {
			b.personalAssistantToday.SetFolderDigestReader(b.personalAssistantFolderDigest)
		}
		b.personalAssistantFolderDigest.SetMissionUnresolved(engine.MissionUnresolved)
		// The second-brain ask is the first message after HQ; the folder
		// hand-over is never shown as a message beside it.
		if b.personalAssistantSecondBrain != nil {
			b.personalAssistantFolderDigest.SetFirstPromptOwned(b.personalAssistantSecondBrain.OwnsFirstPrompt)
		}
		b.personalAssistantFolderDigest.SetOnOutcome(func(context.Context, string, personalassistant.FolderOffer) {
			engine.Complete(progression.ShowFolderQuestID)
		})
	}
	if b.progressionHandler != nil {
		// SetAfterReset holds one callback: Reset Getting Started re-arms both
		// first-message receipts, never the notes connection, and marks the HQ
		// built again when it still is.
		b.progressionHandler.SetAfterReset(func(ctx context.Context) error {
			b.recompleteBuiltHQ(ctx, engine)
			if b.personalAssistantFolderDigest == nil {
				return nil
			}
			if err := b.personalAssistantFolderDigest.ClearFirstPrompt(ctx, userprofile.LocalUserID); err != nil {
				return err
			}
			if b.personalAssistantSecondBrain != nil {
				return b.personalAssistantSecondBrain.ResetAsk(ctx, userprofile.LocalUserID)
			}
			return nil
		})
	}
	// Show your assistant a folder also completes when the person links a
	// folder of theirs as a workspace through Home's Add folder, which is where
	// the HQ's Quests panel sends them for this quest (quests-one-list FR21).
	// That create carries no folder-offer marker, so the engine's own Match
	// never sees it; the linked folder is the same evidence the startup scan
	// already grandfathers the quest with.
	if b.eventBus != nil {
		b.eventBus.SubscribeToEventType(workspace.EventWorkspaceCreated, func(ev workspace.Event) {
			if workspaceLinksAFolder(b.starterWorkspaces(), b.workspaceFolderPath, ev.WorkspaceID) {
				engine.Complete(progression.ShowFolderQuestID)
			}
		})
	}
	// See what your assistant found (Mission 03): the first look of a folder
	// the user showed the assistant finishing with a result. The event does
	// not carry the task's template context, so the folder store is read for
	// it. Whether the look was started from Home or from the workspace page
	// makes no difference.
	if b.eventBus != nil {
		b.eventBus.SubscribeToEventType(workspace.EventTaskCompleted, func(ev workspace.Event) {
			if folderFirstTaskFinished(b.starterWorkspaces(), ev) {
				engine.Complete(progression.FolderFirstLookQuestID)
			}
		})
	}

	// Installs whose backfill ran before the starter missions existed get one
	// silent grandfathering pass for them (PRD FR44): a connected source or an
	// existing brief shows as done, with no toast storm and no Craft paid for
	// past work. Runs before Backfill, which covers a fresh install on its own.
	// The pass once named Tidy your Downloads too; that mission left the graph,
	// and the show-folder pass below reads its persisted completion instead.
	scanner := progression.ScannerFunc(b.scanProgression)
	if marked, err := engine.ReconcileOnce(starterMissionsReconcileKey, scanner,
		progression.ConnectSourceQuestID, progression.FirstBriefQuestID,
	); err != nil {
		logger.Warn("Starter missions reconcile failed", logger.Fields{"error": err})
	} else if marked > 0 {
		logger.Info("Starter missions grandfathered", logger.Fields{"quests": marked})
	}
	// Installs that hired their assistant before Meet your assistant existed
	// see it complete, silently and without Craft (PRD FR34).
	if marked, err := engine.ReconcileOnce(meetAssistantReconcileKey, scanner, progression.MeetAssistantQuestID); err != nil {
		logger.Warn("Meet your assistant reconcile failed", logger.Fields{"error": err})
	} else if marked > 0 {
		logger.Info("Meet your assistant grandfathered", logger.Fields{"quests": marked})
	}
	// Installs that finished the retired Tidy mission, or already linked an
	// outside folder as a project, see Show your assistant a folder done
	// (FR43). A Tidy that was only skipped stays open.
	if marked, err := engine.ReconcileOnce(showFolderReconcileKey, scanner, progression.ShowFolderQuestID); err != nil {
		logger.Warn("Show your assistant a folder reconcile failed", logger.Fields{"error": err})
	} else if marked > 0 {
		logger.Info("Show your assistant a folder grandfathered", logger.Fields{"quests": marked})
	}
	// Installs where a folder's first look already finished before See what
	// your assistant found existed see it done, silently and without Craft.
	if marked, err := engine.ReconcileOnce(folderFirstLookReconcileKey, scanner, progression.FolderFirstLookQuestID); err != nil {
		logger.Warn("See what your assistant found reconcile failed", logger.Fields{"error": err})
	} else if marked > 0 {
		logger.Info("See what your assistant found grandfathered", logger.Fields{"quests": marked})
	}

	// Installs with a second brain Ori set up before the first-week missions
	// existed see a capture, a journal or a project they already have as done,
	// silently, from the notes on disk.
	if marked, err := engine.ReconcileOnce(secondBrainFirstWeekReconcileKey, scanner, progression.SecondBrainFirstWeekQuestIDs()...); err != nil {
		logger.Warn("Second brain first-week reconcile failed", logger.Fields{"error": err})
	} else if marked > 0 {
		logger.Info("Second brain first-week missions grandfathered", logger.Fields{"quests": marked})
	}
	// Installs whose brief already has weather see Add weather to your Daily
	// Brief done, silently and without Craft (quests-one-list FR9).
	if marked, err := engine.ReconcileOnce(briefWeatherReconcileKey, scanner, progression.AddWeatherQuestID); err != nil {
		logger.Warn("Brief weather reconcile failed", logger.Fields{"error": err})
	} else if marked > 0 {
		logger.Info("Brief weather quest grandfathered", logger.Fields{"quests": marked})
	}
	// Milestones an install had already reached when milestones started paying
	// show reached, silently and without Craft (quests-milestones D14, FR44):
	// ten finished tickets already on disk, and the recorded actions the
	// snapshot can see.
	if marked, err := engine.ReconcileOnce(milestonesReconcileKey, scanner, engine.MilestoneIDs()...); err != nil {
		logger.Warn("Milestones reconcile failed", logger.Fields{"error": err})
	} else if marked > 0 {
		logger.Info("Milestones grandfathered", logger.Fields{"quests": marked})
	}
	// "Not now" said on the weather invitation before it was a quest is that
	// quest put off (FR12). Skip is idempotent and never undoes a completion.
	if weather := b.hqBriefWeather(context.Background()); weather != nil && weather.InvitationDismissed && !weather.Enabled {
		if err := engine.Skip(progression.AddWeatherQuestID); err != nil {
			logger.Debug("Weather quest not put off", logger.Fields{"error": err.Error()})
		}
	}

	// One-time backfill so established installs are grandfathered silently.
	if err := engine.Backfill(scanner); err != nil {
		logger.Warn("Onboarding progression backfill failed", logger.Fields{"error": err})
	}
	// Meet your assistant gates every other mission, so it must never stay open
	// while an assistant is hired: after a quest reset, or if the process died
	// between the hire's commit and its hook. The hire cannot be repeated, so
	// nothing else could ever complete it. The passes above ran first, so an
	// upgraded install is already marked here and is not paid; the economy
	// pays a quest at most once besides.
	if b.assistantHired() {
		engine.Complete(progression.MeetAssistantQuestID)
	}
	// The same holds for the HQ: every quest that needs it waits on the
	// (hidden) Build My HQ quest, and only a designation completes that. An
	// install reset before this pass existed gets its HQ quests back here.
	b.recompleteBuiltHQ(context.Background(), engine)
	// Reconcile installs whose one-time progression backfill predates this quest.
	// Complete is idempotent, and the widget suppresses announcements on its first
	// status load, so a restart cannot replay the first-day flow or toast old work.
	if b.personalAssistantService != nil {
		if state, err := b.personalAssistantService.Get(context.Background(), userprofile.LocalUserID); err == nil && state.FirstAssignment == personalassistant.FirstAssignmentCompleted {
			engine.Complete(progression.ConnectSourceQuestID)
		}
	}
	// Recover a durable folder-agent report whose hook was missed (or predates
	// that wiring). Like the durable hire above, this must not require another
	// paid look. Complete is idempotent and never reopens a skipped mission.
	b.reconcileFolderAgentMissions(context.Background())
	// Pay a weekly quest earned this week whose payment a crash interrupted.
	// The economy pays once per quest and week, so this pays nothing already
	// paid; it is not a timer and grants nothing that was not earned.
	engine.SettleWeekly()

	// The milestones the server observes are reached from here on, now that the
	// passes above have marked what an install had already reached without
	// paying it (quests-milestones D14): Finish 10 tickets from the count, which
	// each ticket finished or deleted counts again; Give an agent a ticket and
	// Set up a trigger or schedule from the ticket an event names; Add a second
	// agent from the workspaces the list reads, here and on every read.
	b.milestonesArmed.Store(true)
	b.watchFinishedTickets()
	b.watchTicketMilestones()
	b.observeTeamWorkspace()
}

// scanProgression gathers a best-effort Snapshot of existing state for the
// backfill scan. It covers the cheap, high-value counts (workspaces, agents,
// notes, assistant rename); deeper per-workspace counts are not loaded here, so
// those quests complete live for everyone going forward.
func (b *ServerBuilder) scanProgression() progression.Snapshot {
	var snap progression.Snapshot

	var workspaceIDs []string
	if b.workspaceStore != nil {
		if ids, err := b.workspaceStore.List(); err == nil {
			workspaceIDs = ids
			snap.Workspaces = len(ids)
		}
	}

	if b.st != nil {
		snap.Agents = len(b.st.ListAgents())
	}

	if profile := b.onboardingMgr.GetUserProfile(); profile != nil && !profile.PersonalizedAt.IsZero() {
		snap.Personalized = true
	}

	hqWorkspaceID := ""
	if b.personalHQService != nil {
		if status, err := b.personalHQService.Status(context.Background(), userprofile.LocalUserID); err == nil && status.Valid {
			snap.HasPersonalHQ = true
			hqWorkspaceID = status.WorkspaceID
		}
	}

	if b.personalAssistantService != nil {
		if state, err := b.personalAssistantService.Get(context.Background(), userprofile.LocalUserID); err == nil {
			snap.FirstAssignmentCompleted = state.FirstAssignment == personalassistant.FirstAssignmentCompleted
		}
	}

	// Mission 01: the assistant is already hired.
	snap.AssistantHired = b.assistantHired()

	if b.progressionEngine != nil {
		snap.LegacyTidyCompleted = b.progressionEngine.HasCompleted(progression.TidyDownloadsQuestID)
	}
	snap.LinkedProjectWorkspaces = linkedProjectWorkspaces(b.starterWorkspaces(), b.workspaceFolderPath)

	// Mission 03: a folder's first look that already finished with a result.
	snap.FolderFirstTaskFinished = anyFolderFirstTaskFinished(b.starterWorkspaces())

	// Mission 04: any source already connected, on any branch.
	snap.EmailOpsReady = b.emailSetupEverReady()
	snap.CalendarReady = b.calendarConnected(context.Background())
	snap.ProjectWorkspaces = scanStarterWorkspaces(b.starterWorkspaces(), hqWorkspaceID)
	if b.progressionEngine != nil {
		snap.LegacyFirstDayCompleted = b.progressionEngine.HasCompleted(progression.PersonalAssistantFirstDayQuestID)
	}

	// Mission 05: HQ already has a Daily Brief revision.
	if b.dailyBriefService != nil {
		snap.HasBriefRevision = briefRevisionExists(b.dailyBriefService, hqWorkspaceID)
	}
	// Add weather to your Daily Brief: the HQ's brief already has weather on.
	if weather := b.hqBriefWeather(context.Background()); weather != nil {
		snap.BriefWeatherOn = weather.Enabled
	}

	// The milestones already reached (quests-milestones D14): finished tickets,
	// tickets an agent finished, scheduled tickets and workspace memory. This
	// reads every workspace's tickets and memory, which is why it is here, in
	// the one-time passes, and never on the list's poll. Two agents in one
	// workspace come from the cached workspaces.
	evidence := b.scanMilestoneEvidence()
	snap.FinishedTickets = evidence.finished
	snap.AgentTasksDone = evidence.agentDone
	snap.ScheduledTasks = evidence.scheduled
	snap.MemoryWrites = evidence.memory
	snap.TeamWorkspaces = teamWorkspaces(b.starterWorkspaces())

	// Connect your second brain: a notes folder is already connected.
	if b.personalAssistantSecondBrain != nil {
		if _, connected, err := b.personalAssistantSecondBrain.ConnectedSource(context.Background(), userprofile.LocalUserID); err == nil {
			snap.SecondBrainConnected = connected
		}
		// The first-week missions read what Ori already wrote into the folder.
		if kinds, ok := b.personalAssistantSecondBrain.WrittenKinds(context.Background(), userprofile.LocalUserID); ok {
			snap.SecondBrainCaptured = kinds[secondbrain.NoteKindCapture] > 0
			snap.SecondBrainJournaled = kinds[secondbrain.NoteKindJournal] > 0
			snap.SecondBrainProject = kinds[secondbrain.NoteKindProject] > 0
		}
	}

	// Count notes only until we find one — the quest just needs "> 0".
	if b.sessionStore != nil {
		ctx := context.Background()
		for _, id := range workspaceIDs {
			notes, err := b.sessionStore.ListNotesByWorkspace(ctx, id)
			if err != nil {
				continue
			}
			if len(notes) > 0 {
				snap.Notes = len(notes)
				break
			}
		}
	}

	return snap
}

// workspaceFolderPath returns a workspace's own folder, or "" when unknown.
func (b *ServerBuilder) workspaceFolderPath(workspaceID string) string {
	if b == nil || b.workspaceFileStore == nil {
		return ""
	}
	path, err := b.workspaceFileStore.GetFolderPath(workspaceID)
	if err != nil {
		return ""
	}
	return path
}

// linkedProjectWorkspaces counts active workspaces whose primary project
// directory points outside the workspace's own folder — a folder the user
// linked, as showing one does, rather than a project a blueprint scaffolded.
func linkedProjectWorkspaces(src starterWorkspaceSource, folderPath func(workspaceID string) string) int {
	if src == nil {
		return 0
	}
	count := 0
	for id, ws := range src.CachedWorkspaces() {
		if ws == nil || ws.GetStatus() != workspace.StatusActive {
			continue
		}
		primary, _ := ws.SharedData[projecttemplates.PrimaryDirectoryIDKey].(string)
		if strings.TrimSpace(primary) == "" {
			continue
		}
		ref, err := ws.GetDirectoryReference(strings.TrimSpace(primary))
		if err != nil || ref == nil || strings.TrimSpace(ref.Path) == "" {
			continue
		}
		own := ""
		if folderPath != nil {
			own = folderPath(id)
		}
		if own != "" && pathInsideFolder(ref.Path, own) {
			continue
		}
		count++
	}
	return count
}

// workspaceLinksAFolder reports whether the workspace links a folder of the
// user's: it is anchored to an outside folder, or its primary project
// directory points outside its own folder. That is showing Ori a folder, the
// same evidence linkedProjectWorkspaces grandfathers Show your assistant a
// folder with.
func workspaceLinksAFolder(src starterWorkspaceSource, folderPath func(workspaceID string) string, workspaceID string) bool {
	if src == nil || strings.TrimSpace(workspaceID) == "" {
		return false
	}
	ws, err := src.Get(workspaceID)
	if err != nil || ws == nil || ws.GetStatus() != workspace.StatusActive {
		return false
	}
	if ws.IsAnchored() {
		return true
	}
	primary, _ := ws.SharedData[projecttemplates.PrimaryDirectoryIDKey].(string)
	if strings.TrimSpace(primary) == "" {
		return false
	}
	ref, err := ws.GetDirectoryReference(strings.TrimSpace(primary))
	if err != nil || ref == nil || strings.TrimSpace(ref.Path) == "" {
		return false
	}
	own := ""
	if folderPath != nil {
		own = folderPath(workspaceID)
	}
	return own == "" || !pathInsideFolder(ref.Path, own)
}

// pathInsideFolder reports whether path sits under folder (or is it). Both
// are compared as they resolve on disk, so a store that recorded one through
// a symlinked temp directory still matches.
func pathInsideFolder(path, folder string) bool {
	rel, err := filepath.Rel(resolvedPath(folder), resolvedPath(path))
	if err != nil {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

// resolvedPath is the cleaned path with symlinks resolved when it exists.
func resolvedPath(path string) string {
	cleaned := filepath.Clean(path)
	if resolved, err := filepath.EvalSymlinks(cleaned); err == nil {
		return resolved
	}
	return cleaned
}

// assistantHired reports whether the local user's relationship owns a hired
// assistant profile (awaiting_hq, provisioning_hq, active, or paused).
//
// It reads the persisted relationship rather than the read projection: an
// active assistant whose HQ link fails validation projects as repair_needed,
// but it was still hired, and Meet your assistant must not reopen and lock
// every other mission because of it.
func (b *ServerBuilder) assistantHired() bool {
	if b.personalAssistantStore == nil {
		return false
	}
	state, err := b.personalAssistantStore.GetState(context.Background(), userprofile.LocalUserID)
	return err == nil && state != nil && state.Status.HasOwnedProfile()
}

// currentBriefReader is the part of dailybrief.Service the backfill reads.
type currentBriefReader interface {
	GetCurrent(ctx context.Context, workspaceID string) (*dailybrief.Revision, error)
}

// briefRevisionExists reports whether HQ already has a Daily Brief revision,
// the backfill evidence for Mission 04. No HQ means no brief.
func briefRevisionExists(briefs currentBriefReader, hqWorkspaceID string) bool {
	if briefs == nil || strings.TrimSpace(hqWorkspaceID) == "" {
		return false
	}
	revision, err := briefs.GetCurrent(context.Background(), hqWorkspaceID)
	return err == nil && revision != nil
}
