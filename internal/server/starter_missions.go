package server

import (
	"context"
	"net/url"
	"strings"

	"github.com/johnjallday/ori-agent/internal/calendarhttp"
	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/internal/filejanitor"
	"github.com/johnjallday/ori-agent/internal/hostquests"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/progression"
	"github.com/johnjallday/ori-agent/internal/secondbrain"
	"github.com/johnjallday/ori-agent/internal/setupjourney"
	"github.com/johnjallday/ori-agent/internal/setupwizard"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// fileJanitorBlueprintID is the File Janitor blueprint's template ID, the one
// new workspaces record. The retired Downloads Janitor ID still identifies a
// File Janitor workspace created before the rename.
const fileJanitorBlueprintID = "file-janitor"

// calendarOpsBlueprintID is the Calendar Ops blueprint's template ID.
const calendarOpsBlueprintID = "calendar-ops"

// calendarStationKey is the Personal HQ's Calendar station, the door to a
// connection to the calendars on this Mac.
const calendarStationKey = personalassistant.CalendarStationKey

// starterWorkspaceSource is the provenance-hydrated workspace read the starter
// missions use. The SQLite-primary list does not carry TemplateProvenance, so
// every "which blueprint is this" check reads the folder store instead.
//
// The mission context runs on the Quests widget's poll, so candidates come from
// the folder store's metadata cache (no chat history or tasks) and only a
// matching workspace is re-read from disk for its current setup state.
type starterWorkspaceSource interface {
	CachedWorkspaces() map[string]*workspace.Workspace
	Get(id string) (*workspace.Workspace, error)
}

// starterWorkspaces returns the folder store, or nil when it is not wired. The
// explicit nil check keeps a nil *FileStore from becoming a non-nil interface.
func (b *ServerBuilder) starterWorkspaces() starterWorkspaceSource {
	if b.workspaceFileStore == nil {
		return nil
	}
	return b.workspaceFileStore
}

// starterMissionContext supplies the per-user state the starter missions
// resolve their Quests card from (tasks/prd-starter-missions.md FR7).
//
// It runs on every GET /api/progression, which the Home widget polls, so every
// read here is local and cheap. Each source is read at call time rather than
// captured, because several of them are wired after progression is, and a nil
// source leaves its field zero.
func (b *ServerBuilder) starterMissionContext() progression.MissionContext {
	var mission progression.MissionContext
	ctx := context.Background()

	if b.personalAssistantService != nil {
		if state, err := b.personalAssistantService.Get(ctx, userprofile.LocalUserID); err == nil && state != nil {
			for _, focus := range state.FocusAreas {
				mission.FocusAreas = append(mission.FocusAreas, string(focus))
			}
			mission.ModelConfigured = state.Availability.Model.Available
		}
	}

	if slug, ready, ok := findJanitorWorkspace(b.starterWorkspaces()); ok {
		mission.FileJanitor = &progression.MissionWorkspace{Slug: slug, WizardReady: ready}
	}

	// The email branch opens the one-card setup; the guided quest stays
	// reachable for anyone who already started it.
	mission.EmailQuestURL = emailSetupURL
	// Only the email branch shows "In progress", and only while Mission 03 is
	// open, so the setup journey is read just for that case.
	if progression.ChooseConnectSourceBranch(mission.FocusAreas) == progression.BranchEmail &&
		(b.progressionEngine == nil || !b.progressionEngine.HasCompleted(progression.ConnectSourceQuestID)) {
		mission.EmailQuestStarted = b.emailSetupStarted()
	}

	// Read your first Daily Brief opens the station where the brief is read;
	// Scan recent apps and Add weather open the HQ's Quests panel on themselves.
	if slug := b.personalHQSlug(ctx); slug != "" {
		mission.DailyBriefURL = dailybrief.StationURL(slug)
		mission.HQQuestsURL = "/workspaces/" + url.PathEscape(slug) + "?mode=details"
		// "Connect your calendar" opens the Calendar station where the
		// calendars on this Mac can be connected (FR48), read without
		// starting the helper; elsewhere today's creator path.
		if progression.ChooseConnectSourceBranch(mission.FocusAreas) == progression.BranchCalendar && b.calendarMacOffered(ctx) {
			mission.CalendarConnectURL = workspace.StationURL(slug, calendarStationKey)
		}
	}

	// Whether the two quests that need this computer or a provider can apply
	// (quests-one-list FR5): both reads are local settings and memory.
	mission.RecentAppsUnavailable = b.smartOnboardingHandler == nil || b.smartOnboardingHandler.RecentAppsUnavailable()
	mission.WeatherUnavailable = !(briefWeatherProvider{configManager: b.configManager}).Available()

	// Finish two tickets applies to someone with a workspace where a ticket can
	// be run (quests-this-week FR38), read from the folder store's cache.
	mission.CanRunTickets = canRunTickets(b.starterWorkspaces())
	// Review a Farm's results applies to someone with a Farm, and links to the
	// one with new results to open.
	mission.HasFarm, mission.FarmResultURL = b.weeklyFarmContext(ctx)

	// Finish 10 tickets shows its count until it is reached, from the count the
	// server keeps (quests-milestones FR41); a reached one is never counted.
	if b.finishTenTicketsOpen() {
		mission.FinishedTickets, mission.FinishedTicketsKnown = b.finishedTicketCount()
	}
	// Add a second agent is seen here: adding an agent to a workspace publishes
	// nothing, and the cached workspaces say it. Before the "Earned" read below,
	// so a milestone reached now shows what it paid.
	b.observeTeamWorkspace()
	// What each reached milestone paid, for "Earned +N" on its row.
	mission.MilestoneEarned = b.milestoneEarnedContext(ctx)

	// See what your assistant found resolves from the latest folder workspace's
	// first look. It is read only while the mission is open: once it is done or
	// skipped the card no longer shows it.
	if b.progressionEngine == nil || b.progressionEngine.MissionUnresolved(progression.FolderFirstLookQuestID) {
		mission.FolderFirstTask = b.missionFirstTask(ctx)
	}

	if b.personalAssistantSecondBrain != nil {
		// Whether the notes quests can apply at all (quests-one-list FR5). The
		// connection read is the record and one stat of the folder: no vault
		// discovery and no note reads, so it is cheap enough for every poll.
		if view, err := b.personalAssistantSecondBrain.ConnectionStatus(ctx, userprofile.LocalUserID); err == nil {
			mission.NotesDeclined, mission.NotesNotOris = notesApplicability(view)
		}
		// Set up your notes names the vault Ori found (FR34). Detection is cached
		// for five minutes, so the widget's polling costs one sidecar read.
		if !mission.NotesDeclined &&
			(b.progressionEngine == nil || b.progressionEngine.MissionUnresolved(progression.SecondBrainQuestID)) {
			if view, err := b.personalAssistantSecondBrain.Status(ctx, userprofile.LocalUserID); err == nil &&
				view.Status == personalassistant.SecondBrainNotConnected && len(view.Detected) > 0 {
				mission.SecondBrainVault = view.Detected[0].Name
			}
		}
	}

	return mission
}

// notesApplicability reads, from the notes connection, whether the person said
// they keep no notes (and connected none since), and whether the notes they
// connected are their own vault, which Ori never writes to.
func notesApplicability(view personalassistant.SecondBrainView) (declined, notOris bool) {
	if view.Source != nil {
		return false, view.Source.Origin != secondbrain.OriginCreatedByOri
	}
	return view.Status == personalassistant.SecondBrainNotConnected && view.Ask.State == secondbrain.AskDeclined, false
}

// missionFirstTask is where the first look of the user's most recent folder
// workspace stands, for Mission 03's card. The folder digest picks the look, so
// the card and the Home receipt always follow the same one. The zero value
// means there is nothing to point at.
func (b *ServerBuilder) missionFirstTask(ctx context.Context) progression.MissionFirstTask {
	if b.personalAssistantFolderDigest == nil {
		return progression.MissionFirstTask{}
	}
	view, ok, err := b.personalAssistantFolderDigest.LatestFirstLook(ctx, userprofile.LocalUserID)
	if err != nil || !ok {
		return progression.MissionFirstTask{}
	}
	return missionFirstTaskOf(view)
}

// missionFirstTaskOf is the mission card's reading of a first look. A look that
// cannot start, or that paused to ask something, carries the one sentence that
// says why.
func missionFirstTaskOf(view personalassistant.FolderFirstTaskView) progression.MissionFirstTask {
	task := progression.MissionFirstTask{
		WorkspaceName: view.WorkspaceName, WorkspaceRoute: view.WorkspaceRoute,
		FolderName: view.FolderName, State: progression.MissionFirstTaskState(view.State),
		CanStart: view.CanStart, TicketRoute: view.TicketRoute,
		Assessment: view.Recipe != "", CanRetry: view.CanRetry,
	}
	switch {
	case view.Recipe != "" && view.State == personalassistant.FolderFirstTaskFailed:
		// An assessment that did not finish says why, and where that is repaired
		// when it has to be before another try.
		task.Blocked = view.Message
		task.BlockedURL, task.BlockedLabel = view.RepairRoute, view.RepairLabel
	case view.State == personalassistant.FolderFirstTaskWaiting:
		task.Blocked = view.Message
	case view.State == personalassistant.FolderFirstTaskSeeded && !view.CanStart:
		task.Blocked = view.Message
		switch {
		case view.Recipe != "":
			// An assessment names its own repair: the assistant's model is
			// chosen on the Agents page, not in the system settings.
			task.BlockedURL, task.BlockedLabel = view.RepairRoute, view.RepairLabel
		case view.Reason == personalassistant.FolderFirstTaskReasonNoModel:
			// A missing model is fixed in Settings, not in the workspace.
			task.BlockedURL, task.BlockedLabel = systemModelSettingsURL, "Open Settings"
		}
	}
	return task
}

// systemModelSettingsURL is where the user adds the model a first look needs.
const systemModelSettingsURL = "/settings#system-model"

// folderFirstTaskView reads where a workspace's first look stands and adds the
// one fact only the server knows: with no model configured, a start would
// fail, so the view says so instead of offering the button.
func (b *ServerBuilder) folderFirstTaskView(ctx context.Context, workspaceID string, modelConfigured bool) (personalassistant.FolderFirstTaskView, bool) {
	if b == nil || b.sessionHandler == nil {
		return personalassistant.FolderFirstTaskView{}, false
	}
	view, ok := b.sessionHandler.FolderFirstTaskView(ctx, workspaceID)
	if !ok {
		return personalassistant.FolderFirstTaskView{}, false
	}
	if view.Recipe == workspace.FirstTaskRecipeFolderSummary {
		// This uses its assigned execution agent/model, never the PA system model.
		return view, true
	}
	if view.Recipe != "" {
		// An assessment runs on its own workspace's assistant and that
		// assistant's model, which its gate has already checked. The personal
		// assistant's model has nothing to do with it.
		view.Readiness = b.softwareAssessmentReadiness(ctx, view)
		return view, true
	}
	if view.State == personalassistant.FolderFirstTaskSeeded && view.CanStart && !modelConfigured {
		view.CanStart = false
		view.Reason = personalassistant.FolderFirstTaskReasonNoModel
		view.Message = personalassistant.FolderFirstTaskMessage(view.Reason, view.WorkspaceName)
		view.Detail = personalassistant.FolderFirstTaskViewDetail(view, "")
	}
	return view, true
}

// assistantModelConfigured reports whether a model is available to the
// assistant, the same reading Read your first Daily Brief uses.
func (b *ServerBuilder) assistantModelConfigured(ctx context.Context) bool {
	if b == nil || b.personalAssistantService == nil {
		return false
	}
	state, err := b.personalAssistantService.Get(ctx, userprofile.LocalUserID)
	return err == nil && state != nil && state.Availability.Model.Available
}

// folderFirstTaskFinished reports whether a task.completed event is a folder's
// first look finishing with a result, which is what See what your assistant
// found pays for. The event names only the workspace and the task, so the
// folder store supplies the task's template context. A start from the workspace
// page counts exactly as a start from Home does: the mission watches the
// result, not the button.
func folderFirstTaskFinished(src starterWorkspaceSource, ev workspace.Event) bool {
	if src == nil || ev.Type != workspace.EventTaskCompleted || strings.TrimSpace(ev.WorkspaceID) == "" {
		return false
	}
	taskID, _ := ev.Data["task_id"].(string)
	if strings.TrimSpace(taskID) == "" {
		return false
	}
	ws, err := src.Get(ev.WorkspaceID)
	if err != nil || ws == nil {
		return false
	}
	task := personalassistant.FindFolderFirstTask(ws)
	if task == nil || task.ID != strings.TrimSpace(taskID) {
		return false
	}
	result, _ := ev.Data["result"].(string)
	if strings.TrimSpace(result) == "" {
		result = task.Result
	}
	return strings.TrimSpace(result) != ""
}

// anyFolderFirstTaskFinished reports whether any active workspace already holds
// a finished first look, the grandfathering evidence for Mission 03. Tasks are
// not in the metadata cache, so each candidate is read from disk; this runs
// only in the one-time startup passes, never on a poll.
func anyFolderFirstTaskFinished(src starterWorkspaceSource) bool {
	if src == nil {
		return false
	}
	for id, lean := range src.CachedWorkspaces() {
		if lean == nil || lean.GetStatus() != workspace.StatusActive || strings.EqualFold(lean.Kind, "group") ||
			!ownedBy(lean, userprofile.LocalUserID) {
			continue
		}
		ws, err := src.Get(id)
		if err != nil || ws == nil || ws.GetStatus() != workspace.StatusActive {
			continue
		}
		if personalassistant.FolderFirstTaskFinishedWithResult(personalassistant.FindFolderFirstTask(ws)) {
			return true
		}
	}
	return false
}

// personalHQSlug is the local user's valid Personal HQ's folder slug, or ""
// when no valid HQ is designated. The Daily Brief station's link and the HQ's
// Quests panel link are built from it.
func (b *ServerBuilder) personalHQSlug(ctx context.Context) string {
	if b == nil || b.personalHQService == nil {
		return ""
	}
	status, err := b.personalHQService.Status(ctx, userprofile.LocalUserID)
	if err != nil || !status.Valid || status.Workspace == nil {
		return ""
	}
	return strings.TrimSpace(status.Workspace.FolderSlug)
}

// briefStationURLFor is the Daily Brief station link for the workspace a brief
// belongs to, or "" when that workspace's browser route cannot be read.
func (b *ServerBuilder) briefStationURLFor(workspaceID string) string {
	if b == nil || b.sessionStore == nil {
		return ""
	}
	ws, err := b.sessionStore.GetWorkspace(context.Background(), strings.TrimSpace(workspaceID))
	if err != nil || ws == nil {
		return ""
	}
	return dailybrief.StationURL(ws.FolderSlug)
}

// emailSetupStatus reads the guided Email Ops setup without creating it.
func (b *ServerBuilder) emailSetupStatus() (*setupjourney.JourneyProjection, bool) {
	if b.setupJourneyService == nil {
		return nil, false
	}
	ctx := context.Background()
	scoped, err := b.setupJourneyService.ForHostQuest(ctx, userprofile.LocalUserID, hostquests.EmailOpsSetupQuestID)
	if err != nil {
		return nil, false
	}
	projection, exists, err := scoped.Status(ctx, userprofile.LocalUserID)
	if err != nil || !exists || projection == nil {
		return nil, false
	}
	return projection, true
}

// emailSetupStarted is true when the guided email setup exists and is not ready.
func (b *ServerBuilder) emailSetupStarted() bool {
	projection, exists := b.emailSetupStatus()
	return exists && projection.Lifecycle != setupjourney.LifecycleReady
}

// emailSetupEverReady is true when the guided email setup has been ready once.
func (b *ServerBuilder) emailSetupEverReady() bool {
	projection, exists := b.emailSetupStatus()
	return exists && projection.FirstCompletedAt != nil
}

// onEmailSetupFirstReady completes Mission 03 when the guided Email Ops setup
// first reaches ready. Every other journey is ignored.
func onEmailSetupFirstReady(engine *progression.Engine) func(userID string, key setupjourney.QuestKey) {
	return func(_ string, key setupjourney.QuestKey) {
		if engine == nil || key.Source != setupjourney.QuestSourceHost || key.ID != hostquests.EmailOpsSetupQuestID {
			return
		}
		engine.Complete(progression.ConnectSourceQuestID)
	}
}

// calendarBindingConnected reports whether a workspace.updated event is a new
// MCP binding that leaves a Calendar Ops workspace connected, the calendar
// branch of Mission 03. The event names only the workspace, so the folder store
// supplies its provenance and bindings; whether that counts as connected is the
// calendar resolver's definition (calendarhttp.CalendarOpsFinished).
func calendarBindingConnected(src starterWorkspaceSource, ev workspace.Event) bool {
	if src == nil || ev.Type != workspace.EventWorkspaceUpdated || strings.TrimSpace(ev.WorkspaceID) == "" {
		return false
	}
	if action, _ := ev.Data["action"].(string); action != "mcp_binding_created" {
		return false
	}
	ws, err := src.Get(ev.WorkspaceID)
	return err == nil && ws != nil && ws.IsFromTemplate(calendarOpsBlueprintID) &&
		calendarhttp.CalendarOpsFinished(ws)
}

// calendarConnected is the missions' "calendar connected" check: the one
// calendar resolver's answer, read without starting anything. A finished
// Calendar Ops workspace or a saved connection to the calendars on this Mac
// both count (FR48).
func (b *ServerBuilder) calendarConnected(ctx context.Context) bool {
	if b == nil || b.calendarOpsHandler == nil {
		return false
	}
	src, err := b.calendarOpsHandler.CalendarSource(ctx, userprofile.LocalUserID, calendarhttp.SourceProbe)
	return err == nil && src.Connected()
}

// calendarMacOffered reports, from the calendar resolver's probe, that nothing
// is connected and the calendars on this Mac can be connected here.
func (b *ServerBuilder) calendarMacOffered(ctx context.Context) bool {
	if b == nil || b.calendarOpsHandler == nil {
		return false
	}
	src, err := b.calendarOpsHandler.CalendarSource(ctx, userprofile.LocalUserID, calendarhttp.SourceProbe)
	return err == nil && !src.Connected() && src.MacOffered
}

// scanStarterWorkspaces reads the project backfill evidence for Mission 03
// from the folder store: how many active workspaces are projects (not a group,
// not HQ, not a starter blueprint).
func scanStarterWorkspaces(src starterWorkspaceSource, hqWorkspaceID string) (projects int) {
	if src == nil {
		return 0
	}
	for id, lean := range src.CachedWorkspaces() {
		if lean == nil || lean.GetStatus() != workspace.StatusActive || !ownedBy(lean, userprofile.LocalUserID) {
			continue
		}
		templateID := ""
		if provenance := lean.GetTemplateProvenance(); provenance != nil {
			templateID = provenance.TemplateID
		}
		if id == hqWorkspaceID || strings.EqualFold(lean.Kind, "group") || progression.IsStarterTemplateID(templateID) {
			continue
		}
		projects++
	}
	return projects
}

// isFileJanitorWorkspace reports whether a workspace was created from the File
// Janitor blueprint, under its current or its retired ID.
func isFileJanitorWorkspace(ws *workspace.Workspace) bool {
	return ws != nil && (ws.IsFromTemplate(fileJanitorBlueprintID) || ws.IsFromTemplate(filejanitor.LegacyTemplateID))
}

// ownedBy reports whether a workspace belongs to userID. An empty owner is the
// local single user's, the same rule the Email Ops locator applies.
func ownedBy(ws *workspace.Workspace, userID string) bool {
	owner := strings.TrimSpace(ws.OwnerUserID)
	return owner == "" || strings.EqualFold(owner, strings.TrimSpace(userID))
}

// wizardReady reports whether a workspace's setup wizard has ever passed.
// CompletedAt survives a later regression, which is the right reading for a
// mission: the user did finish setup.
func wizardReady(ws *workspace.Workspace) bool {
	progress := ws.GetSetupWizardProgress()
	return progress != nil && progress.CompletedAt != nil
}

// findJanitorWorkspace returns the local user's File Janitor workspace for
// Mission 02. Progression is per install and single-user, so ownership is
// checked against the local user. A ready one wins, because any ready workspace
// completes the mission; among equals the most recently updated wins. ok is
// false when none exists.
// canRunTickets reports whether any active workspace, not a group, has an agent:
// somewhere a ticket can be run, so Finish two tickets can apply
// (quests-this-week FR38). The cached copies are enough; nothing is re-read.
func canRunTickets(src starterWorkspaceSource) bool {
	if src == nil {
		return false
	}
	for _, ws := range src.CachedWorkspaces() {
		if ws != nil && ws.Kind != "group" && ws.GetStatus() == workspace.StatusActive && len(ws.AgentInstances) > 0 {
			return true
		}
	}
	return false
}

func findJanitorWorkspace(src starterWorkspaceSource) (slug string, ready bool, ok bool) {
	if src == nil {
		return "", false, false
	}
	var best *workspace.Workspace
	bestReady := false
	for id, lean := range src.CachedWorkspaces() {
		// Provenance never changes after creation, so the cached copy is enough
		// to pick candidates.
		if lean == nil || lean.GetStatus() != workspace.StatusActive || !isFileJanitorWorkspace(lean) {
			continue
		}
		ws, err := src.Get(id)
		if err != nil || ws == nil || ws.GetStatus() != workspace.StatusActive ||
			!ownedBy(ws, userprofile.LocalUserID) || !isFileJanitorWorkspace(ws) {
			continue
		}
		candidateReady := wizardReady(ws)
		better := best == nil ||
			(candidateReady && !bestReady) ||
			(candidateReady == bestReady && ws.UpdatedAt.After(best.UpdatedAt)) ||
			// The cache is a map; break exact ties by ID so the card is stable.
			(candidateReady == bestReady && ws.UpdatedAt.Equal(best.UpdatedAt) && ws.ID < best.ID)
		if better {
			best, bestReady = ws, candidateReady
		}
	}
	if best == nil {
		return "", false, false
	}
	return best.FolderSlug, bestReady, true
}

// janitorWorkspaceByID reports whether a workspace ID names an active File
// Janitor workspace, for the wizard completion hook, which receives only an ID.
func janitorWorkspaceByID(src starterWorkspaceSource, workspaceID string) bool {
	if src == nil || strings.TrimSpace(workspaceID) == "" {
		return false
	}
	ws, err := src.Get(workspaceID)
	return err == nil && ws != nil && ws.GetStatus() == workspace.StatusActive && isFileJanitorWorkspace(ws)
}

// composeCompletionHooks runs every consumer, in order, for one completion.
// setupwizard.Service holds a single hook slot, so every consumer is composed
// here rather than replacing the one before it.
func composeCompletionHooks(hooks ...setupwizard.CompletionHook) setupwizard.CompletionHook {
	return func(ctx context.Context, workspaceID string) {
		for _, hook := range hooks {
			if hook != nil {
				hook(ctx, workspaceID)
			}
		}
	}
}

// completeShowFolderOnWizardReady completes Mission 03 when the setup wizard
// that just reached ready belongs to a File Janitor workspace: a tidy is one
// of the two things showing a folder can lead to (FR42).
//
// The engine is read at call time. Progression is built after the setup wizard
// is wired, so capturing it at wiring time would bind nil forever.
func (b *ServerBuilder) completeShowFolderOnWizardReady(_ context.Context, workspaceID string) {
	engine := b.progressionEngine
	if engine == nil || !janitorWorkspaceByID(b.starterWorkspaces(), workspaceID) {
		return
	}
	engine.Complete(progression.ShowFolderQuestID)
}
