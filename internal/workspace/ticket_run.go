package workspace

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

// Ticket ←→ Workspace Run coupling
// (tasks/prd-workspace-ticket-management.md FR-26 through FR-33, FR-95,
// FR-100, FR-134).
//
// The whole point of this file is that a Run's status and a Ticket's state are
// different things (FR-8). A Run says what happened on one attempt; the Ticket
// says where the work stands. The mapping between them is deliberately narrow:
//
//   - A successful Run moves an In Progress Ticket to Review. Never to Done —
//     acceptance is a human act (FR-28, FR-29, FR-30).
//   - A failed, timed-out, rejected, or cancelled Run leaves the Ticket open In
//     Progress and raises a needs-attention signal derived from the latest
//     attempt. The Ticket does not enter a failure state, because the work is
//     still wanted (FR-32).
//   - Nothing here ever closes a Ticket, and nothing here ever reopens one.

// SaveExecutionSnapshot applies one of the manual executor's checkpoints.
// Call under the workspace store lock. The executor holds its own snapshot
// across model calls, including the last trace write after publishing Review.
// Links and ticket edits belong to the live record, never to that snapshot.
func (t *Task) SaveExecutionSnapshot(next Task) error {
	if t.TicketVersion > next.TicketVersion {
		// A content edit can be merged. A different transition (including a
		// decision immediately after completion) or a newer run wins outright.
		n := len(t.StateHistory)
		if len(next.StateHistory) < n || (n > 0 && !t.StateHistory[n-1].Timestamp.Equal(next.StateHistory[n-1].Timestamp)) ||
			(t.CurrentRunID != "" && t.CurrentRunID != next.CurrentRunID) {
			return ErrTicketVersionConflict
		}
	}
	// Copy execution fields onto the live task, not the other way round:
	// schedule, result storage, dependencies and other authored fields can
	// change through legacy editors that do not bump TicketVersion.
	if len(next.StateHistory) > len(t.StateHistory) {
		touchTicket(t)
	}
	if next.Status == TaskStatusPending || t.To == "" || t.To == "unassigned" {
		// Explicit switch-and-retry or a dependency's initial assignment.
		t.To, t.AssignedNodeID = next.To, next.AssignedNodeID
	}
	t.Status, t.TicketState, t.StateHistory = next.Status, next.TicketState, next.StateHistory
	t.AwaitingExecutionIntent, t.CurrentRunID = next.AwaitingExecutionIntent, next.CurrentRunID
	t.StartedAt, t.CompletedAt, t.LastRun = next.StartedAt, next.CompletedAt, next.LastRun
	t.Result, t.ResultType, t.StructuredResult, t.Error = next.Result, next.ResultType, next.StructuredResult, next.Error
	t.ExecutionMode, t.ExecutionSteps, t.Progress = next.ExecutionMode, next.ExecutionSteps, next.Progress
	t.ExecutionTrace, t.ExecutionHistory, t.ExecutionCount = next.ExecutionTrace, next.ExecutionHistory, next.ExecutionCount
	t.AssistantOperationRun = next.AssistantOperationRun
	// Context is shared with the legacy editor (labels, attachments, etc.).
	// Merge only the executor's scratch keys, including their removal on reset.
	for _, key := range []string{
		"human_loop", "structured_output", "execution_retry", TaskContextFirstTaskFailure,
		"user_assist_choice", "user_assist_fields", "user_assist_message",
		"execution_step_waiting", "execution_step_waiting_index",
		"execution_blocked_step_index", "execution_blocked_step_title", runtimeFileFallbackApprovalKey,
	} {
		if value, ok := next.Context[key]; ok {
			if t.Context == nil {
				t.Context = map[string]any{}
			}
			t.Context[key] = value
		} else {
			delete(t.Context, key)
		}
	}
	return nil
}

// TicketRunOutcome is how one execution attempt finished.
type TicketRunOutcome string

const (
	TicketRunSucceeded TicketRunOutcome = "succeeded"
	TicketRunFailed    TicketRunOutcome = "failed"
	TicketRunTimedOut  TicketRunOutcome = "timed_out"
	TicketRunRejected  TicketRunOutcome = "rejected"
	TicketRunCancelled TicketRunOutcome = "cancelled"
)

// Succeeded reports whether the attempt produced an acceptable result.
func (o TicketRunOutcome) Succeeded() bool { return o == TicketRunSucceeded }

// TicketRunResult carries what a finished Run wants to record on its Ticket.
// Everything except Outcome is attempt-level data that is stored but never
// interpreted as lifecycle state.
type TicketRunResult struct {
	Outcome TicketRunOutcome
	RunID   string
	Actor   string
	Reason  string
	At      time.Time
}

// ApplyRunOutcome moves a Ticket according to a finished Run and reports
// whether the Ticket's canonical state actually changed.
//
// It is safe to call twice with the same Run and safe to call late: the only
// transition it will ever make is In Progress → Review, so a duplicate
// callback finds the Ticket already in Review and does nothing, and a callback
// that arrives after the user has accepted, cancelled, or reopened the work
// finds a state it is not allowed to move and leaves it alone (FR-134).
//
// That guard is the reason this returns a bool instead of an error: a late
// callback is not a failure, it is a race that resolved in the user's favour.
func (t *Task) ApplyRunOutcome(result TicketRunResult) bool {
	if t == nil {
		return false
	}
	at := result.At
	if at.IsZero() {
		at = time.Now().UTC()
	}
	actor := strings.TrimSpace(result.Actor)
	if actor == "" {
		actor = TicketActorRun
	}

	// A Run outcome only ever speaks about work that is currently running. If
	// the Ticket has moved on — accepted, cancelled, reopened, or pushed back
	// to Ready — the attempt's opinion is stale by definition.
	if t.CanonicalState() != TicketStateInProgress {
		return false
	}

	if !result.Outcome.Succeeded() {
		// The Ticket stays exactly where it is. The failed attempt is already
		// recorded on the record and in the Run's own immutable history; the
		// needs-attention signal is derived from it at read time rather than
		// stored as a lifecycle state that would then need clearing.
		return false
	}

	// Recurring work is never finished by one occurrence (FR-41). Sending a
	// recurring Ticket to Review after every run would put it in a queue the
	// user has to clear on a schedule, and accepting it there would close work
	// that is about to run again. It stays In Progress; each occurrence
	// exposes its own outcome through its own Run.
	//
	// Per-occurrence review is a selected future direction, deliberately not
	// built here.
	if t.IsRecurring() {
		return false
	}

	change := TicketStateChange{
		Actor:     actor,
		ActorID:   "",
		Reason:    strings.TrimSpace(result.Reason),
		RunID:     strings.TrimSpace(result.RunID),
		Timestamp: at.UTC(),
	}
	// TransitionTicket validates legality and appends history; a refusal here
	// would mean the state machine and this mapping disagree, so it is left to
	// surface rather than being forced.
	return t.TransitionTicket(TicketStateReview, change) == nil
}

// IsRecurring reports whether the Ticket runs on a repeating schedule, as
// opposed to a one-shot execution or a single scheduled time.
//
// This is the distinction FR-41 turns on: a one-shot run finishing means the
// work is done and needs review, while a recurring occurrence finishing means
// only that this occurrence finished.
func (t *Task) IsRecurring() bool {
	if t == nil || t.Schedule == nil || !t.ScheduleEnabled {
		return false
	}
	switch t.Schedule.Type {
	case ScheduleInterval, ScheduleDaily, ScheduleWeekly, ScheduleMonthly, ScheduleCron:
		return true
	}
	// ScheduleOnce and anything unrecognized are treated as one-shot: the
	// safe default is to surface the result for review rather than to leave
	// finished work silently open.
	return false
}

// RequireTicketRunnable is the guard every execution entry point calls before
// starting work. It refuses a Ticket that is not in a state where starting a
// Run makes sense, naming the action so the caller can render an actionable
// message (FR-20, FR-21, FR-26).
//
// Backlog is refused because it is not committed work. Done and Cancelled are
// refused because closed work must be explicitly reopened first — silently
// re-running a Ticket the user closed would erase a decision they made.
func RequireTicketRunnable(task *Task, action string) error {
	if err := RequireTaskNotBacklog(task, action); err != nil {
		return err
	}
	if task == nil {
		return nil
	}
	state := task.CanonicalState()
	if state.Terminal() {
		action = strings.TrimSpace(action)
		if action == "" {
			action = "this action"
		}
		return &TicketValidationError{
			Field: "state",
			Message: action + ": ticket is " + state.Label() +
				"; reopen it to Ready before running it again",
		}
	}
	return nil
}

// scheduledFiringRefusal reports why a schedule must not fire on this ticket now,
// or nil when it may (PRD 760 FR-30). Backlog is not committed and Cancelled was a
// decision to stop. "In Progress" only refuses while a run is active or queued: a
// recurring ticket stays In Progress between occurrences, and its next firing is
// a new attempt on the same ticket.
// ErrScheduledRunBusy is a firing that found this ticket's run still going: in
// progress, queued, or waiting for a choice. That firing is skipped and the
// schedule moves on; it is not a failure of the schedule.
var ErrScheduledRunBusy = errors.New("a run of this ticket is still going")

func scheduledFiringRefusal(t *Task) error {
	if err := RequireTaskNotBacklog(t, "cannot schedule task"); err != nil {
		return err
	}
	state := t.CanonicalState()
	if state == TicketStateCancelled {
		return &TicketValidationError{Field: "state", Message: "cannot schedule a Cancelled ticket"}
	}
	switch t.Status {
	case TaskStatusInProgress, TaskStatusWaitingForChoice:
		return fmt.Errorf("ticket %s: %w", t.ID, ErrScheduledRunBusy)
	case TaskStatusAssigned:
		if state == TicketStateInProgress {
			return fmt.Errorf("ticket %s is queued to run: %w", t.ID, ErrScheduledRunBusy)
		}
	}
	return nil
}

// PrepareScheduledFiring moves a ticket for one firing and queues it for the
// executor (PRD 760 FR-30). State moves only through legal transitions, recorded
// with actor scheduler: Ready to In Progress, Review back to In Progress, Done
// through Ready to In Progress. Legacy assigned is set last because it is how the
// executor finds queued work; TransitionTicket's projection alone would read as
// already running, and nothing would pick it up.
func (t *Task) PrepareScheduledFiring(at time.Time) error {
	if err := scheduledFiringRefusal(t); err != nil {
		return err
	}
	at = at.UTC()
	ResetTaskRuntime(t)
	change := TicketStateChange{Actor: TicketActorScheduler, Reason: "Scheduled run", Timestamp: at}
	if t.CanonicalState() == TicketStateDone {
		if err := t.TransitionTicket(TicketStateReady, change); err != nil {
			return err
		}
	}
	if t.CanonicalState() != TicketStateInProgress {
		if err := t.TransitionTicket(TicketStateInProgress, change); err != nil {
			return err
		}
	}
	t.AwaitingExecutionIntent = false
	t.ForceStatus(TaskStatusAssigned)
	touchTicket(t)
	return nil
}

// StartTicketRun moves a Ticket into In Progress for an execution attempt and
// records the Run that is about to begin (FR-26, FR-27).
//
// Ready → In Progress is the ordinary path. A Ticket already In Progress stays
// there and simply adopts the new Run, which is what makes a retry a new
// attempt on the same Ticket rather than a new Ticket (FR-33).
func (t *Task) StartTicketRun(runID, actor string, at time.Time) error {
	if t == nil {
		return nil
	}
	if at.IsZero() {
		at = time.Now().UTC()
	}
	if strings.TrimSpace(actor) == "" {
		actor = TicketActorUser
	}
	if runID = strings.TrimSpace(runID); runID != "" {
		t.CurrentRunID = runID
	}
	// Starting work clears the waiting marker: an explicit run IS the
	// execution intent the marker was waiting for (FR-24, FR-25).
	t.AwaitingExecutionIntent = false

	if t.CanonicalState() == TicketStateInProgress {
		// A retry on already-running work. The previous attempt's error is
		// cleared so the needs-attention signal reflects THIS attempt, while
		// the attempt itself remains in execution history (FR-33).
		t.Error = ""
		return nil
	}

	return t.TransitionTicket(TicketStateInProgress, TicketStateChange{
		Actor:     actor,
		RunID:     runID,
		Timestamp: at.UTC(),
	})
}
