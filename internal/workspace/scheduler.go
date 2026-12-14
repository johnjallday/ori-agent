package workspace

import (
	"context"
	"errors"
	"fmt"

	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/robfig/cron/v3"
	"sync"
	"time"
)

// MissionTrigger is the bridge into the run-execution layer for mission runs.
// The scheduler calls it when a workspace's mission cadence fires; the
// concrete implementation (lives outside this package to avoid an import
// cycle with workspacerun) is responsible for creating the actual
// WorkspaceRun, augmenting the system prompt, applying the autonomy gate,
// parsing findings into opportunities, and updating mission tracking fields.
//
// Returning the run ID lets the scheduler write it back onto trace/audit
// fields if needed; returning an error increments the failure count.
type MissionTrigger interface {
	TriggerMissionRun(ctx context.Context, workspaceID string, cycleOrdinal int) (runID string, err error)
}

// AssistantReflectionTrigger runs the dedicated bounded reflection path. It is
// separate from task execution so a cadence can never acquire workspace tools
// or mutate a project as an ordinary agent task.
type AssistantReflectionTrigger interface {
	TriggerAssistantReflection(ctx context.Context, stationID string) error
}

// TaskScheduler handles automatic execution of scheduled tasks
type TaskScheduler struct {
	workspaceStore             Store
	eventBus                   *EventBus
	pollInterval               time.Duration
	admissionGate              *resetstate.WorkGate
	wakeScheduler              WakeScheduler
	missionTrigger             MissionTrigger
	assistantReflectionTrigger AssistantReflectionTrigger
	privateAppPoll             func([]*Workspace, time.Time)

	stopChan chan struct{}
	wg       sync.WaitGroup

	// missionInFlight tracks workspaces with a mission run currently executing
	// on a background goroutine, so a later poll tick doesn't launch a second
	// concurrent run before the first finishes and advances NextMissionRunAt.
	missionMu          sync.Mutex
	missionInFlight    map[string]bool
	reflectionMu       sync.Mutex
	reflectionInFlight map[string]bool
	// missionRunning describes the manual and first-goal runs started through
	// StartMissionRun while they execute, for the UI's in-flight state.
	missionRunning map[string]MissionRunInFlight

	// Optional per-agent inputs for the Goal toolbox preflight that runs before
	// a cadence-driven run (see preflightGoalToolbox). Nil is safe.
	toolboxSkills   ToolboxMigrationSkillSource
	toolboxCapacity ToolboxMigrationCapacitySource

	// missionModelCheck reports whether a workspace's goal runs have a model
	// to run on. Optional: nil skips the check.
	missionModelCheck     MissionModelCheck
	missionReadinessCheck MissionReadinessCheck
}

// WakeCandidate describes the next task run that may need a macOS wake event.
type WakeCandidate struct {
	WorkspaceID string
	TaskID      string
	TaskName    string
	RunAt       time.Time
	LeadMinutes int
}

// WakeScheduler programs system wake events for wake-enabled task schedules.
type WakeScheduler interface {
	SyncNextWake(candidates []WakeCandidate) error
}

// SchedulerConfig contains configuration for the task scheduler
type SchedulerConfig struct {
	AdmissionGate *resetstate.WorkGate // Shared runtime gate; nil means reset is unsupported
	PollInterval  time.Duration        // How often to check for scheduled tasks
	WakeScheduler WakeScheduler
}

// NewTaskScheduler creates a new task scheduler
func NewTaskScheduler(store Store, config SchedulerConfig) *TaskScheduler {
	if config.PollInterval == 0 {
		config.PollInterval = 1 * time.Minute // Default: check every minute
	}

	return &TaskScheduler{
		workspaceStore:     store,
		admissionGate:      config.AdmissionGate,
		pollInterval:       config.PollInterval,
		wakeScheduler:      config.WakeScheduler,
		stopChan:           make(chan struct{}),
		missionInFlight:    make(map[string]bool),
		reflectionInFlight: make(map[string]bool),
	}
}

// SetEventBus sets the event bus for publishing events
func (ts *TaskScheduler) SetEventBus(eventBus *EventBus) {
	ts.eventBus = eventBus
}

// SetMissionTrigger attaches the mission-run bridge. Without one the scheduler
// silently skips mission cadence checks (matching how it behaves before a
// MissionTrigger is wired in at server startup).
func (ts *TaskScheduler) SetMissionTrigger(trigger MissionTrigger) {
	ts.missionTrigger = trigger
}

func (ts *TaskScheduler) SetAssistantReflectionTrigger(trigger AssistantReflectionTrigger) {
	ts.assistantReflectionTrigger = trigger
}

// SetPrivateAppPoll adds a bounded local-only poll before the scheduler starts.
func (ts *TaskScheduler) SetPrivateAppPoll(poll func([]*Workspace, time.Time)) {
	ts.privateAppPoll = poll
}

// Start begins the scheduler polling loop
func (ts *TaskScheduler) Start() {
	release, err := ts.admissionGate.Enter()
	if err != nil {
		return
	}
	defer release()

	logger.Debug("Task scheduler started", logger.Fields{"poll_interval": ts.pollInterval})

	ts.wg.Add(1)
	go ts.pollLoop()
}

// Stop gracefully stops the scheduler
func (ts *TaskScheduler) Stop() {
	logger.Debug("Stopping task scheduler", logger.Fields{})
	close(ts.stopChan)
	ts.wg.Wait()
	logger.Info("Task scheduler stopped", logger.Fields{})
}

// pollLoop continuously polls for scheduled tasks
func (ts *TaskScheduler) pollLoop() {
	defer ts.wg.Done()

	ticker := time.NewTicker(ts.pollInterval)
	defer ticker.Stop()

	// Run immediately on start
	ts.checkScheduledTasks()

	for {
		select {
		case <-ts.stopChan:
			return
		case <-ticker.C:
			ts.checkScheduledTasks()
		}
	}
}

// checkScheduledTasks checks all workspaces for tasks with schedules that need to run.
// This is the main polling function called on every tick (default: every minute).
//
// Execution flow:
//  1. List all workspaces
//  2. Filter to active workspaces only
//  3. For each task with Schedule != nil && ScheduleEnabled:
//     a. Check if NextRun time has arrived (now >= NextRun)
//     b. Validate max_runs limit not exceeded
//     c. Validate end_date not passed
//     d. Reset and re-execute task if all checks pass
//
// Note: Uses pointer iteration (&ws.Tasks[i]) to allow in-place modifications
func (ts *TaskScheduler) checkScheduledTasks() {
	release, err := ts.admissionGate.Enter()
	if err != nil {
		return
	}
	defer release()

	workspaces, err := ts.listActiveWorkspacesForScheduling()
	if err != nil {
		logger.Error("Failed to list workspaces", logger.Fields{"error": err})
		return
	}

	now := time.Now()
	wakeCandidates := make([]WakeCandidate, 0)
	if ts.privateAppPoll != nil {
		defer ts.privateAppPoll(workspaces, now)
	}

	for _, ws := range workspaces {
		if ws == nil {
			continue
		}

		// Only process active workspaces (skip paused/archived workspaces)
		if ws.Status != StatusActive {
			continue
		}

		if err := RequireWorkspaceExecution(context.Background(), ts.workspaceStore, ws.ID, true); err != nil {
			continue
		}
		// Check each task with an enabled schedule
		// Use pointer iteration to allow in-place modifications of task state
		for i := range ws.Tasks {
			task := &ws.Tasks[i]

			// Skip tasks without schedules or disabled schedules
			if task.Schedule == nil || !task.ScheduleEnabled {
				continue
			}

			// Check if it's time to run (NextRun must be set and in the past/present)
			if task.NextRun == nil || task.NextRun.After(now) {
				continue
			}

			if ts.shouldSkipMissedTaskRun(task, now) {
				ts.skipMissedTaskSchedule(ws, task, now)
				continue
			}

			// VALIDATION 1: Check if max runs reached
			// max_runs=0 means unlimited executions
			if task.Schedule.MaxRuns > 0 && task.ExecutionCount >= task.Schedule.MaxRuns {
				logger.Debug("📅 Task schedule reached max runs, disabling", logger.Fields{"task_id": task.ID, "maxruns": task.Schedule.MaxRuns})
				if err := MutateTaskAndSave(ts.workspaceStore, ws, task.ID, func(t *Task) error {
					t.ScheduleEnabled = false
					t.NextRun = nil
					return nil
				}); err != nil {
					logger.Error("Failed to disable task schedule", logger.Fields{"error": err, "task_id": task.ID})
				}
				continue
			}

			// VALIDATION 2: Check if end date passed
			// end_date is optional; nil means no end date
			if task.Schedule.EndDate != nil && now.After(*task.Schedule.EndDate) {
				logger.Debug("📅 Task schedule passed end date, disabling", logger.Fields{"task_id": task.ID})
				if err := MutateTaskAndSave(ts.workspaceStore, ws, task.ID, func(t *Task) error {
					t.ScheduleEnabled = false
					t.NextRun = nil
					return nil
				}); err != nil {
					logger.Error("Failed to disable task schedule", logger.Fields{"error": err, "task_id": task.ID})
				}
				continue
			}

			// All checks passed - execute the scheduled task
			ts.executeTaskSchedule(ws, task, now)
		}

		// Also check legacy ScheduledTasks for backward compatibility during migration
		ts.checkLegacyScheduledTasks(ws, now)
		// Check workspace mission cadence. A mission run executes a full LLM
		// pipeline, so it runs on its own goroutine rather than inline — doing
		// it inline would stall every later workspace's scheduled-task and wake
		// checks for the duration. The in-flight claim prevents the next tick
		// from launching a second run before this one advances NextMissionRunAt.
		if ts.missionDue(ws, now) {
			if finishMission, err := ts.acquireMissionRun(ws.ID); err == nil {
				missionWS, missionNow := ws, now
				ts.wg.Go(func() {
					defer finishMission()
					ts.checkAdmittedMissionCadence(missionWS, missionNow)
				})
			}
		}
		if ts.assistantReflectionDue(ws, now) && ts.claimAssistantReflection(ws.ID) {
			finishReflection, err := ts.admissionGate.Enter()
			if err != nil {
				ts.releaseAssistantReflection(ws.ID)
				return
			}
			stationID := ws.ID
			ts.wg.Go(func() {
				defer finishReflection()
				defer ts.releaseAssistantReflection(stationID)
				if err := RequireWorkspaceExecution(context.Background(), ts.workspaceStore, stationID, true); err != nil {
					return
				}
				if err := ts.assistantReflectionTrigger.TriggerAssistantReflection(context.Background(), stationID); err != nil {
					logger.Warn("Assistant reflection schedule failed", logger.Fields{"station_id": stationID, "error": err})
				}
			})
		}
		wakeCandidates = append(wakeCandidates, collectWakeCandidates(ws, now)...)
	}

	if ts.wakeScheduler != nil {
		if err := ts.wakeScheduler.SyncNextWake(wakeCandidates); err != nil {
			logger.Warn("Failed to sync macOS wake schedule", logger.Fields{"error": err})
		}
	}
}

// listActiveWorkspacesForScheduling returns the workspaces to scan this tick.
// When the store supports the scheduling-optimized listing (SQLite-backed, chat
// history omitted) it is used; otherwise it falls back to List()+Get() so any
// Store still works. The scheduler reads only scheduling state and routes writes
// through Update (which re-fetches the full record), so the lighter view is safe.
func (ts *TaskScheduler) listActiveWorkspacesForScheduling() ([]*Workspace, error) {
	if sl, ok := ts.workspaceStore.(schedulingLister); ok {
		return sl.ListActiveForScheduling()
	}

	ids, err := ts.workspaceStore.List()
	if err != nil {
		return nil, err
	}
	out := make([]*Workspace, 0, len(ids))
	for _, id := range ids {
		ws, err := ts.workspaceStore.Get(id)
		if err != nil {
			continue
		}
		out = append(out, ws)
	}
	return out, nil
}

func collectWakeCandidates(ws *Workspace, now time.Time) []WakeCandidate {
	if ws == nil || ws.Status != StatusActive {
		return nil
	}

	candidates := make([]WakeCandidate, 0)
	for i := range ws.Tasks {
		task := &ws.Tasks[i]
		if task.Schedule == nil || !task.ScheduleEnabled || !task.WakeMacEnabled || task.NextRun == nil {
			continue
		}
		if !task.NextRun.After(now) {
			continue
		}
		leadMinutes := task.WakeLeadMinutes
		if leadMinutes <= 0 {
			leadMinutes = 5
		}
		candidates = append(candidates, WakeCandidate{
			WorkspaceID: ws.ID,
			TaskID:      task.ID,
			TaskName:    task.ScheduleName,
			RunAt:       *task.NextRun,
			LeadMinutes: leadMinutes,
		})
	}
	return candidates
}

func (ts *TaskScheduler) shouldSkipMissedTaskRun(task *Task, now time.Time) bool {
	if task == nil || task.NextRun == nil || task.SleepPolicy != "skip" {
		return false
	}
	grace := ts.pollInterval + 30*time.Second
	if grace < 90*time.Second {
		grace = 90 * time.Second
	}
	return now.Sub(*task.NextRun) > grace
}

func (ts *TaskScheduler) skipMissedTaskSchedule(ws *Workspace, task *Task, now time.Time) {
	if ws == nil || task == nil || task.Schedule == nil || task.NextRun == nil {
		return
	}

	missedAt := *task.NextRun
	var nextRun *time.Time

	if err := MutateTaskAndSave(ts.workspaceStore, ws, task.ID, func(t *Task) error {
		if changedChatFiring(t, task) {
			return nil
		}
		if t.Schedule == nil {
			return fmt.Errorf("task %q has no schedule", t.ID)
		}
		nextRun = CalculateNextRun(*t.Schedule, now)
		t.NextRun = nextRun
		if nextRun == nil {
			t.ScheduleEnabled = false
		}
		t.ExecutionHistory = append(t.ExecutionHistory, TaskExecution{
			TaskID:     t.ID,
			ExecutedAt: missedAt,
			Status:     "skipped",
			Summary:    "Skipped because Ori was asleep.",
		})
		if len(t.ExecutionHistory) > maxRecordedTaskExecutions {
			t.ExecutionHistory = t.ExecutionHistory[len(t.ExecutionHistory)-maxRecordedTaskExecutions:]
		}
		return nil
	}); err != nil {
		logger.Error("Failed to record skipped scheduled task", logger.Fields{"error": err, "task_id": task.ID})
		return
	}
	if ts.eventBus != nil {
		ts.eventBus.Publish(NewWorkspaceEvent(EventWorkspaceUpdated, ws.ID, "scheduler.skip", map[string]any{
			"task_id":   task.ID,
			"missed_at": missedAt,
			"next_run":  nextRun,
		}))
	}
}

// checkLegacyScheduledTasks handles old ScheduledTask entities for backward compatibility
func (ts *TaskScheduler) checkLegacyScheduledTasks(ws *Workspace, now time.Time) {
	for i := range ws.ScheduledTasks {
		st := &ws.ScheduledTasks[i]

		if !st.Enabled {
			continue
		}

		if st.NextRun == nil || st.NextRun.After(now) {
			continue
		}

		if st.Schedule.MaxRuns > 0 && st.ExecutionCount >= st.Schedule.MaxRuns {
			st.Enabled = false
			st.NextRun = nil
			if err := ws.UpdateScheduledTask(*st); err != nil {
				logger.Error("Failed to update scheduled task", logger.Fields{"error": err, "task_id": st.ID})
			}
			if err := ts.workspaceStore.Save(ws); err != nil {
				logger.Error("Failed to save workspace", logger.Fields{"error": err})
			}
			continue
		}

		if st.Schedule.EndDate != nil && now.After(*st.Schedule.EndDate) {
			st.Enabled = false
			st.NextRun = nil
			if err := ws.UpdateScheduledTask(*st); err != nil {
				logger.Error("Failed to update scheduled task", logger.Fields{"error": err, "task_id": st.ID})
			}
			if err := ts.workspaceStore.Save(ws); err != nil {
				logger.Error("Failed to save workspace", logger.Fields{"error": err})
			}
			continue
		}

		if st.CanvasNodeID != "" && st.TargetTaskID == "" {
			nextRun := ts.calculateNextRun(st.Schedule, now)
			st.NextRun = nextRun
			if err := ws.UpdateScheduledTask(*st); err != nil {
				logger.Error("Failed to update scheduled task", logger.Fields{"error": err, "task_id": st.ID})
			}
			if err := ts.workspaceStore.Save(ws); err != nil {
				logger.Error("Failed to save workspace", logger.Fields{"error": err})
			}
			continue
		}

		ts.executeScheduledTask(ws, st)
	}
}

// executeTaskSchedule resets a task and queues it for re-execution based on its schedule.
// This is the new approach where schedule is directly on the task.
func (ts *TaskScheduler) executeTaskSchedule(ws *Workspace, task *Task, now time.Time) {
	errChatFiringChanged := errors.New("reviewed firing changed")
	if err := RequireWorkspaceExecution(context.Background(), ts.workspaceStore, ws.ID, true); err != nil {
		return
	}
	logger.Debug("📅 Executing scheduled task", logger.Fields{"task_id": task.ID, "name": task.ScheduleName})

	// Backlog, Cancelled and a run already active or queued do not fire. The
	// refusal is recorded on the ticket, where a person can see it (FR-30).
	if err := scheduledFiringRefusal(task); err != nil {
		if errors.Is(err, ErrScheduledRunBusy) {
			ts.skipBusyFiring(ws, task, now)
			return
		}
		ts.recordTaskScheduleFailure(ws, task, err)
		return
	}

	// Validate task is assigned to an agent
	if task.To == "" || task.To == "unassigned" {
		ts.recordTaskScheduleFailure(ws, task, fmt.Errorf("task is not assigned to an agent"))
		return
	}

	var (
		nextRun        *time.Time
		executionCount int
		scheduleName   string
	)

	if err := MutateTaskAndSave(ts.workspaceStore, ws, task.ID, func(t *Task) error {
		// A pause, edit, cancel or another firing may have won since the poll.
		if changedChatFiring(t, task) || (FirstTaskRecipe(t) == ChatRecipe && t.NextRun.After(now)) {
			return errChatFiringChanged
		}
		if t.Schedule == nil {
			return fmt.Errorf("task %q has no schedule", t.ID)
		}

		// Move the ticket and queue this firing's run.
		if err := t.PrepareScheduledFiring(now); err != nil {
			return fmt.Errorf("scheduler: %w", err)
		}

		// Update schedule tracking
		// The run this firing queued records its own execution and count, with
		// its real outcome. Counting the firing too made one run read as two, and
		// made MaxRuns stop at half.
		t.LastRun = &now
		if FirstTaskRecipe(t) == ChatRecipe {
			t.Context[chatFiring] = now.UTC().Format(time.RFC3339Nano)
		}
		t.FailureCount = 0 // Reset failure count on successful trigger

		// Calculate next run
		nextRun = CalculateNextRun(*t.Schedule, now)
		t.NextRun = nextRun

		// Auto-disable one-time schedules
		if nextRun == nil {
			t.ScheduleEnabled = false
			logger.Info("📅 Task schedule completed (one-time execution), disabling", logger.Fields{"task_id": t.ID})
		}

		executionCount = t.ExecutionCount
		scheduleName = t.ScheduleName
		return nil
	}); err != nil {
		if errors.Is(err, errChatFiringChanged) {
			return
		}
		logger.Error("Failed to record scheduled task execution", logger.Fields{"error": err, "task_id": task.ID})
		// A firing that could not start is a failure the ticket shows, never a
		// silent skip.
		ts.recordTaskScheduleFailure(ws, task, err)
		return
	}

	// Publish events
	if ts.eventBus != nil {
		ts.eventBus.Publish(NewScheduledTaskEvent(EventScheduledTaskTriggered, ws.ID, task.ID, scheduleName, map[string]any{
			"task_id":         task.ID,
			"task_created":    false,
			"execution_count": executionCount,
			"next_run":        nextRun,
			"timestamp":       now,
		}))

		ts.eventBus.Publish(NewWorkspaceEvent(EventWorkspaceUpdated, ws.ID, "scheduler", map[string]any{
			"task_id":         task.ID,
			"execution_count": executionCount,
			"next_run":        nextRun,
		}))
	}
}

// skipBusyFiring records a firing that found the ticket's run still going and
// moves the schedule to its next time. It counts no failure, so a long run never
// switches a recurring schedule off.
func (ts *TaskScheduler) skipBusyFiring(ws *Workspace, task *Task, now time.Time) {
	if err := MutateTaskAndSave(ts.workspaceStore, ws, task.ID, func(t *Task) error {
		if changedChatFiring(t, task) {
			return nil
		}
		t.ExecutionHistory = append(t.ExecutionHistory, TaskExecution{
			TaskID:     t.ID,
			ExecutedAt: now,
			Status:     "skipped",
			Error:      "Skipped: the last run of this ticket was still going.",
		})
		if len(t.ExecutionHistory) > maxRecordedTaskExecutions {
			t.ExecutionHistory = t.ExecutionHistory[len(t.ExecutionHistory)-maxRecordedTaskExecutions:]
		}
		if t.Schedule != nil {
			t.NextRun = CalculateNextRun(*t.Schedule, now)
			if t.NextRun == nil {
				t.ScheduleEnabled = false
			}
		}
		return nil
	}); err != nil {
		logger.Error("Failed to record a skipped firing", logger.Fields{"error": err, "task_id": task.ID})
	}
}

// recordTaskScheduleFailure updates task schedule bookkeeping and emits failure events.
func (ts *TaskScheduler) recordTaskScheduleFailure(ws *Workspace, task *Task, err error) {
	logger.Error("Failed to execute scheduled task", logger.Fields{"task_id": task.ID, "err": err})

	var (
		failureCount int
		disabled     bool
		scheduleName string
	)

	if mutErr := MutateTaskAndSave(ts.workspaceStore, ws, task.ID, func(t *Task) error {
		if changedChatFiring(t, task) {
			return nil
		}
		t.FailureCount++
		t.ExecutionHistory = append(t.ExecutionHistory, TaskExecution{
			TaskID:     t.ID,
			ExecutedAt: time.Now(),
			Status:     "failed",
			Error:      err.Error(),
		})
		if len(t.ExecutionHistory) > maxRecordedTaskExecutions {
			t.ExecutionHistory = t.ExecutionHistory[len(t.ExecutionHistory)-maxRecordedTaskExecutions:]
		}

		// Auto-disable after 5 consecutive failures
		if t.FailureCount >= 5 {
			logger.Warn("Task schedule disabled after consecutive failures", logger.Fields{"task_id": t.ID, "failure_count": t.FailureCount})
			t.ScheduleEnabled = false
		}

		failureCount = t.FailureCount
		disabled = !t.ScheduleEnabled
		scheduleName = t.ScheduleName
		return nil
	}); mutErr != nil {
		logger.Error("Failed to record scheduled task failure", logger.Fields{"error": mutErr, "task_id": task.ID})
		return
	}

	if ts.eventBus != nil {
		ts.eventBus.Publish(NewScheduledTaskEvent(EventScheduledTaskFailed, ws.ID, task.ID, scheduleName, map[string]any{
			"error":         err.Error(),
			"failure_count": failureCount,
			"timestamp":     time.Now(),
			"disabled":      disabled,
		}))
	}
}

// executeScheduledTask creates a Task from a ScheduledTask and updates the schedule.
// This function handles:
// 1. Task creation from scheduled task template
// 2. Execution tracking (success/failure counts, history)
// 3. Next run calculation
// 4. Auto-disable on failure threshold (5 consecutive failures)
// 5. Event publishing for UI updates
func (ts *TaskScheduler) executeScheduledTask(ws *Workspace, st *ScheduledTask) {
	if err := RequireWorkspaceExecution(context.Background(), ts.workspaceStore, ws.ID, true); err != nil {
		return
	}
	logger.Debug("📅 Executing scheduled task", logger.Fields{"task_id": st.ID, "name": st.Name})

	now := time.Now()

	// Schedulers MUST be linked to an existing task node
	// The prompt-based mode has been removed - all schedulers now rerun existing tasks
	if st.TargetTaskID == "" {
		logger.Warn("📅 Scheduler has no target task linked - skipping execution", logger.Fields{
			"scheduler_id": st.ID,
			"name":         st.Name,
		})
		// Calculate next run but don't execute
		nextRun := ts.calculateNextRun(st.Schedule, now)
		st.NextRun = nextRun
		st.LastRun = &now
		if err := ws.UpdateScheduledTask(*st); err != nil {
			logger.Error("Failed to update scheduled task", logger.Fields{"error": err})
		}
		if err := ts.workspaceStore.Save(ws); err != nil {
			logger.Error("Failed to save workspace", logger.Fields{"error": err})
		}
		return
	}

	// Execute the linked task (rerunTargetTask handles everything: execution, tracking, next run calculation)
	ts.rerunTargetTask(ws, st, now)
}

// rerunTargetTask resets and queues an existing task for execution based on the scheduler configuration.
func (ts *TaskScheduler) rerunTargetTask(ws *Workspace, st *ScheduledTask, now time.Time) {
	targetTask, err := ws.GetTask(st.TargetTaskID)
	if err != nil {
		ts.recordScheduleFailure(ws, st, fmt.Errorf("target task %s not found: %w", st.TargetTaskID, err), st.TargetTaskID)
		return
	}

	if err := scheduledFiringRefusal(targetTask); err != nil {
		ts.recordScheduleFailure(ws, st, err, targetTask.ID)
		return
	}

	if targetTask.To == "" || targetTask.To == "unassigned" {
		ts.recordScheduleFailure(ws, st, fmt.Errorf("target task %s is not assigned to an agent", targetTask.ID), targetTask.ID)
		return
	}

	// Move the ticket and queue this firing's run.
	if err := ws.MutateTask(targetTask.ID, func(t *Task) error {
		return t.PrepareScheduledFiring(now)
	}); err != nil {
		ts.recordScheduleFailure(ws, st, fmt.Errorf("failed to queue target task %s: %w", targetTask.ID, err), targetTask.ID)
		return
	}

	// Track successful trigger
	st.LastRun = &now
	st.ExecutionCount++
	st.FailureCount = 0
	st.LastError = ""

	execution := TaskExecution{
		TaskID:     targetTask.ID,
		ExecutedAt: now,
		Status:     "success",
	}
	st.ExecutionHistory = append(st.ExecutionHistory, execution)
	if len(st.ExecutionHistory) > maxRecordedTaskExecutions {
		st.ExecutionHistory = st.ExecutionHistory[len(st.ExecutionHistory)-maxRecordedTaskExecutions:]
	}

	nextRun := ts.calculateNextRun(st.Schedule, now)
	st.NextRun = nextRun

	if nextRun == nil {
		st.Enabled = false
		logger.Info("Scheduled task completed (one-time execution), disabling", logger.Fields{"scheduler_id": st.ID})
	}

	// The ticket has already moved, so it is saved even if the entity's own
	// bookkeeping cannot be updated.
	if err := ws.UpdateScheduledTask(*st); err != nil {
		logger.Error("Failed to update scheduled task", logger.Fields{"error": err})
	}

	if err := ts.workspaceStore.Save(ws); err != nil {
		logger.Error("Failed to save workspace", logger.Fields{"error": err})
		return
	}

	if ts.eventBus != nil {
		event := NewScheduledTaskEvent(EventScheduledTaskTriggered, ws.ID, st.ID, st.Name, map[string]any{
			"task_id":         targetTask.ID,
			"task_created":    false,
			"execution_count": st.ExecutionCount,
			"next_run":        nextRun,
			"timestamp":       now,
			"scheduled_task":  st,
			"target_task_id":  targetTask.ID,
		})
		ts.eventBus.Publish(event)

		workspaceEvent := NewWorkspaceEvent(EventWorkspaceUpdated, ws.ID, "scheduler", map[string]any{
			"scheduled_task_id": st.ID,
			"task_created":      false,
			"execution_count":   st.ExecutionCount,
			"next_run":          nextRun,
			"target_task_id":    targetTask.ID,
		})
		ts.eventBus.Publish(workspaceEvent)
	}
}

// recordScheduleFailure updates scheduler bookkeeping and emits failure events.
func (ts *TaskScheduler) recordScheduleFailure(ws *Workspace, st *ScheduledTask, err error, taskID string) {
	logger.Error("Failed to execute scheduled task", logger.Fields{"task_id": st.ID, "err": err})

	st.FailureCount++
	st.LastError = err.Error()

	execution := TaskExecution{
		TaskID:     taskID,
		ExecutedAt: time.Now(),
		Status:     "failed",
		Error:      err.Error(),
	}
	st.ExecutionHistory = append(st.ExecutionHistory, execution)
	if len(st.ExecutionHistory) > maxRecordedTaskExecutions {
		st.ExecutionHistory = st.ExecutionHistory[len(st.ExecutionHistory)-maxRecordedTaskExecutions:]
	}

	if st.FailureCount >= 5 {
		logger.Warn("Scheduled task disabled after consecutive failures", logger.Fields{"task_id": st.ID, "failure_count": st.FailureCount})
		st.Enabled = false
	}

	if err := ws.UpdateScheduledTask(*st); err != nil {
		logger.Error("Failed to update scheduled task", logger.Fields{"error": err})
	}
	// The failure is shown on the ticket too, not only on the schedule (FR-30).
	if err := ws.MutateTask(taskID, func(t *Task) error {
		t.ExecutionHistory = append(t.ExecutionHistory, execution)
		if len(t.ExecutionHistory) > maxRecordedTaskExecutions {
			t.ExecutionHistory = t.ExecutionHistory[len(t.ExecutionHistory)-maxRecordedTaskExecutions:]
		}
		return nil
	}); err != nil {
		logger.Debug("Scheduled failure has no ticket to show it on", logger.Fields{"task_id": taskID})
	}
	if err := ts.workspaceStore.Save(ws); err != nil {
		logger.Error("Failed to save workspace", logger.Fields{"error": err})
	}

	if ts.eventBus != nil {
		event := NewScheduledTaskEvent(EventScheduledTaskFailed, ws.ID, st.ID, st.Name, map[string]any{
			"error":          st.LastError,
			"failure_count":  st.FailureCount,
			"timestamp":      time.Now(),
			"disabled":       !st.Enabled, // true if disabled after 5 failures
			"scheduled_task": st,
			"target_task_id": taskID,
		})
		ts.eventBus.Publish(event)
	}
}

// calculateNextRun calculates the next execution time based on the schedule configuration.
// It handles multiple schedule types (once, interval, daily, weekly, cron, relative_delay)
// and respects end_date constraints. Returns nil if no future execution should occur.
//
// Schedule type behaviors:
// - ScheduleOnce: Returns ExecuteAt if not yet run (lastRun is zero), nil after execution
// - ScheduleInterval: Adds interval duration to lastRun
// - ScheduleDaily: Schedules for same time next day
// - ScheduleWeekly: Schedules for same time on target weekday next week
// - ScheduleCron: Uses cron expression to calculate next occurrence
// - ScheduleRelativeDelay: Adds delay_duration to lastRun (respects trigger_once flag)
func (ts *TaskScheduler) calculateNextRun(config ScheduleConfig, lastRun time.Time) *time.Time {
	return CalculateNextRun(config, lastRun)
}

// skipPastIntervals advances next by step until it is strictly after now.
// Used by interval/daily/weekly/cron paths so that a long downtime does not
// produce a burst of catch-up firings on the next poll. Caps iterations to
// avoid runaway loops on malformed configs.
func skipPastIntervals(next, now time.Time, step time.Duration) time.Time {
	if step <= 0 {
		return next
	}
	const maxSkips = 100000
	for i := 0; i < maxSkips && !next.After(now); i++ {
		next = next.Add(step)
	}
	return next
}

// nowFunc is overridable in tests so deterministic times can drive
// catch-up behavior. Production callers always observe time.Now.
var nowFunc = time.Now

// CalculateNextRun calculates the next execution time based on the schedule configuration.
func CalculateNextRun(config ScheduleConfig, lastRun time.Time) *time.Time {
	now := nowFunc()
	if config.TimeZone != "" && (config.Type == ScheduleDaily || config.Type == ScheduleWeekly) {
		if lastRun.After(now) {
			now = lastRun
		}
		return NextChatRun(config, now)
	}
	switch config.Type {
	case ScheduleOnce:
		// One-time execution: return ExecuteAt if task hasn't run yet, nil otherwise
		if config.ExecuteAt == nil {
			return nil
		}
		// If lastRun is zero (never run), return the scheduled time
		if lastRun.IsZero() {
			return config.ExecuteAt
		}
		// Already ran once, no next run
		return nil

	case ScheduleInterval:
		// Validate interval is non-zero
		if config.Interval == 0 {
			logger.Warn("Invalid interval schedule: interval is 0", logger.Fields{})
			return nil
		}
		// Simple arithmetic: lastRun + interval duration; if downtime caused
		// the computed tick to fall in the past, skip ahead to the first
		// future tick rather than catch-up firing.
		next := skipPastIntervals(lastRun.Add(config.Interval), now, config.Interval)

		// Check if next run exceeds end date
		if config.EndDate != nil && next.After(*config.EndDate) {
			return nil
		}

		return &next

	case ScheduleDaily:
		// Validate time_of_day is provided (format: "HH:MM")
		if config.TimeOfDay == "" {
			logger.Warn("Invalid daily schedule: time_of_day is empty", logger.Fields{})
			return nil
		}

		// Parse time of day (format: "HH:MM")
		var hour, minute int
		if _, err := fmt.Sscanf(config.TimeOfDay, "%d:%d", &hour, &minute); err != nil {
			logger.Warn("Invalid time_of_day format", logger.Fields{"error": err, "time_of_day": config.TimeOfDay})
			return nil
		}

		// Schedule for same time tomorrow (day + 1).
		// We use time.Date to handle month/year transitions automatically.
		// On long downtime, advance day-by-day until the tick is in the future.
		next := time.Date(lastRun.Year(), lastRun.Month(), lastRun.Day()+1, hour, minute, 0, 0, lastRun.Location())
		next = skipPastIntervals(next, now, 24*time.Hour)

		// Check if next run exceeds end date
		if config.EndDate != nil && next.After(*config.EndDate) {
			return nil
		}

		return &next

	case ScheduleWeekly:
		// Validate time_of_day is provided
		if config.TimeOfDay == "" {
			logger.Warn("Invalid weekly schedule: time_of_day is empty", logger.Fields{})
			return nil
		}

		// Parse time of day
		var hour, minute int
		if _, err := fmt.Sscanf(config.TimeOfDay, "%d:%d", &hour, &minute); err != nil {
			logger.Warn("Invalid time_of_day format", logger.Fields{"time_of_day": config.TimeOfDay, "error": err})
			return nil
		}

		// Calculate next occurrence of target weekday
		// Example: If today is Tuesday (2) and target is Friday (5), daysUntil = 3
		// Example: If today is Friday (5) and target is Tuesday (2), daysUntil = 4 (next week)
		targetWeekday := time.Weekday(config.DayOfWeek)
		currentWeekday := lastRun.Weekday()

		// Calculate days until next occurrence
		daysUntil := int(targetWeekday - currentWeekday)
		if daysUntil <= 0 {
			daysUntil += 7 // Next week (always schedule at least 1 week ahead)
		}

		next := time.Date(
			lastRun.Year(),
			lastRun.Month(),
			lastRun.Day()+daysUntil,
			hour,
			minute,
			0,
			0,
			lastRun.Location(),
		)
		// On long downtime, advance week-by-week until the tick is in the future.
		next = skipPastIntervals(next, now, 7*24*time.Hour)

		// Check if next run exceeds end date
		if config.EndDate != nil && next.After(*config.EndDate) {
			return nil
		}

		return &next

	case ScheduleMonthly:
		if config.TimeOfDay == "" {
			logger.Warn("Invalid monthly schedule: time_of_day is empty", logger.Fields{})
			return nil
		}
		if config.DayOfMonth < 1 || config.DayOfMonth > 31 {
			logger.Warn("Invalid monthly schedule: day_of_month out of range", logger.Fields{"day_of_month": config.DayOfMonth})
			return nil
		}
		var hour, minute int
		if _, err := fmt.Sscanf(config.TimeOfDay, "%d:%d", &hour, &minute); err != nil {
			logger.Warn("Invalid time_of_day format", logger.Fields{"time_of_day": config.TimeOfDay, "error": err})
			return nil
		}

		// Start from the month containing lastRun (or now, if lastRun is zero)
		// and advance one month at a time until the resulting tick is strictly
		// after now. DayOfMonth is clamped to the last valid day of each month
		// so DayOfMonth=31 fires on Feb 28/29 etc.
		base := lastRun
		if base.IsZero() {
			base = now
		}
		year, month := base.Year(), base.Month()
		const maxSkips = 1200 // ~100 years of months
		var next time.Time
		for i := 0; i < maxSkips; i++ {
			day := clampDayOfMonth(year, month, config.DayOfMonth)
			next = time.Date(year, month, day, hour, minute, 0, 0, base.Location())
			if next.After(now) {
				break
			}
			month++
			if month > time.December {
				month = time.January
				year++
			}
		}

		if config.EndDate != nil && next.After(*config.EndDate) {
			return nil
		}
		return &next

	case ScheduleCron:
		// Validate cron expression is provided
		if config.CronExpr == "" {
			logger.Warn("Invalid cron schedule: cron_expr is empty", logger.Fields{})
			return nil
		}

		// Parse cron expression using robfig/cron library
		// Format: minute hour day-of-month month day-of-week
		// Example: "0 9 * * *" = daily at 9:00 AM
		parser := cron.NewParser(cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow)
		schedule, err := parser.Parse(config.CronExpr)
		if err != nil {
			logger.Warn("Invalid cron expression", logger.Fields{"cron_expr": config.CronExpr, "err": err})
			return nil
		}

		// Calculate next execution time from lastRun.
		// On long downtime, schedule.Next(lastRun) can still be in the past;
		// iterate forward until we land on the first tick after now.
		next := schedule.Next(lastRun)
		const maxSkips = 100000
		for i := 0; i < maxSkips && !next.After(now); i++ {
			advanced := schedule.Next(next)
			if !advanced.After(next) {
				// Defensive: cron returned a non-monotonic value; bail out.
				break
			}
			next = advanced
		}

		// Check if next run exceeds end date
		if config.EndDate != nil && next.After(*config.EndDate) {
			return nil
		}

		return &next

	case ScheduleRelativeDelay:
		// Validate delay_duration is non-zero
		if config.DelayDuration == 0 {
			logger.Warn("Invalid relative delay schedule: delay_duration is 0", logger.Fields{})
			return nil
		}

		// If TriggerOnce is true, don't schedule again after first execution
		// This allows "run X minutes after task completion" semantics without repetition
		if config.TriggerOnce {
			return nil
		}

		// Calculate next run as lastRun + DelayDuration
		// This creates a repeating schedule based on when task last ran
		next := lastRun.Add(config.DelayDuration)

		// Check if next run exceeds end date
		if config.EndDate != nil && next.After(*config.EndDate) {
			return nil
		}

		return &next

	default:
		logger.Warn("Unknown schedule type", logger.Fields{"type": config.Type})
		return nil
	}
}

// IsRecurringSchedule reports whether a schedule repeats on its own.
//
// This is the one definition of "recurring" in the codebase (city-economy FR14).
// It lives here rather than in internal/economy because the task executor has to
// classify a finished run — a repeating schedule produces Harvest, everything
// else produces Craft — and importing the economy package from workspace would
// invert the dependency. economy.IsRecurring is the economy-facing name for it.
//
// "once" never recurs, and "relative_delay" recurs only while TriggerOnce is
// false: with it set, the delay fires a single follow-up run and stops.
func IsRecurringSchedule(config *ScheduleConfig) bool {
	if config == nil {
		return false
	}
	switch config.Type {
	case ScheduleInterval, ScheduleDaily, ScheduleWeekly, ScheduleMonthly, ScheduleCron:
		return true
	case ScheduleRelativeDelay:
		return !config.TriggerOnce
	default:
		return false
	}
}

// ValidateCronExpression validates a cron expression
func ValidateCronExpression(expr string) error {
	if expr == "" {
		return fmt.Errorf("cron expression is empty")
	}

	// Parse using standard cron format (minute, hour, day, month, weekday)
	parser := cron.NewParser(cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow)
	_, err := parser.Parse(expr)
	if err != nil {
		return fmt.Errorf("invalid cron expression: %w", err)
	}

	return nil
}

// clampDayOfMonth returns the smaller of requestedDay and the number of days
// in the given month. Used by ScheduleMonthly so DayOfMonth=31 fires on the
// last day of short months instead of rolling into the next month.
func clampDayOfMonth(year int, month time.Month, requestedDay int) int {
	// time.Date with day=0 returns the last day of the previous month, so
	// adding 1 to month and asking for day 0 gives us the days in `month`.
	last := time.Date(year, month+1, 0, 0, 0, 0, 0, time.UTC).Day()
	if requestedDay > last {
		return last
	}
	return requestedDay
}
