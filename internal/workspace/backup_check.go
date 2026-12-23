package workspace

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"strings"
	"time"
)

// Ori's backup check: the ticket a goal run puts first in Backlog while Ori sees
// no fresh backup of a workspace's own work folder, and how a person settles it.
//
// The rule lives here once, so a goal run and a request ask the same question
// (BackupCheckNeeded). It reads nothing itself: the caller hands it the
// workspace's Protection fact as BackupEvidence.

// BackupEvidence is a workspace's stored Protection fact, reduced to what the
// check needs. It holds no path.
type BackupEvidence struct {
	// OwnFolder is false for a workspace with no Protection fact: it has no work
	// folder of its own, so it never gets a check.
	OwnFolder bool
	// Folder is the folder the fact is about, as Files names it: the weakest one
	// when a Base has several.
	Folder string
	// Fresh is the fact reading covered and not overdue. Not covered, overdue,
	// unknown and a read that failed are all no fresh backup.
	Fresh bool
	// Overdue and Unknown only choose the ticket's words.
	Overdue bool
	Unknown bool
	// ProviderLabel, CompletedAt and ObservedAt describe the backup Ori saw.
	// ObservedAt is when the evidence itself was read, not when it was asked for.
	ProviderLabel string
	CompletedAt   *time.Time
	ObservedAt    *time.Time
	// Sentence is the Protection fact's own sentence, for a hold to quote. It is
	// empty where that sentence would call a folder protected that Ori did not
	// read.
	Sentence string
}

// BackupEvidenceReader reads a workspace's stored evidence. It starts no provider
// read and no look at the disk. An error means Ori could not even tell whether
// the workspace has a folder of its own.
type BackupEvidenceReader func(ctx context.Context, workspaceID string) (BackupEvidence, error)

// How a backup check was settled. Only a person settles one. A backup Ori saw
// speaks for as long as it stays fresh; the other two stop the check for good.
const (
	BackupSettledObserved = "observed"
	BackupSettledOwnWord  = "own_word"
	BackupSettledWithout  = "without"
)

// BackupCheckSettlement is what the workspace remembers about its check. It
// outlives the ticket it came from.
type BackupCheckSettlement struct {
	How       string    `json:"how"`
	TicketID  string    `json:"ticket_id,omitempty"`
	SettledAt time.Time `json:"settled_at"`
	Folder    string    `json:"folder,omitempty"`
	// The backup Ori saw, only for BackupSettledObserved.
	ProviderLabel string     `json:"provider_label,omitempty"`
	CompletedAt   *time.Time `json:"completed_at,omitempty"`
	ObservedAt    *time.Time `json:"observed_at,omitempty"`
	// Sentence says it to a person; it is what the ticket and its history show.
	Sentence string `json:"sentence"`
}

// final reports a settlement no later evidence can undo.
func (s *BackupCheckSettlement) final() bool {
	return s != nil && (s.How == BackupSettledOwnWord || s.How == BackupSettledWithout)
}

var (
	// ErrNotBackupCheck refuses the check's own action for any other ticket.
	ErrNotBackupCheck = errors.New("this ticket is not Ori's backup check")
	// ErrNoFreshBackup refuses to record a backup Ori does not see.
	ErrNoFreshBackup = errors.New("no fresh backup of this folder is in Ori's evidence")

	// errBackupCheckNotDue stops a creation whose reason went away meanwhile.
	errBackupCheckNotDue = errors.New("the backup check is not due")
)

// backupCheckNotRunnable keeps every start path off the check. It reads as the
// Backlog refusal those paths already answer with a conflict.
type backupCheckNotRunnable struct{}

func (backupCheckNotRunnable) Error() string {
	return "no agent runs Ori's backup check: you settle it on its ticket"
}
func (backupCheckNotRunnable) Is(target error) bool { return target == ErrBacklogTaskNotRunnable }

// backupCheckFolderMax keeps a very long folder name inside a ticket title.
const backupCheckFolderMax = 200

func backupFolderLabel(name string) string {
	name = strings.Join(strings.Fields(name), " ")
	if name == "" {
		return "this folder"
	}
	if runes := []rune(name); len(runes) > backupCheckFolderMax {
		name = string(runes[:backupCheckFolderMax-1]) + "…"
	}
	return name
}

func (e BackupEvidence) folder() string { return backupFolderLabel(e.Folder) }

// CheckTitles are every title Ori may give the check for this folder: the plain
// one, and the one after a backup Ori once saw. A manager's item with one of them
// is Ori's ticket under another name.
func (e BackupEvidence) CheckTitles() []string {
	return []string{"Check that " + e.folder() + " has a backup", "Check that " + e.folder() + " still has a backup"}
}

// reason is what the ticket says Ori saw, in words that stay true after today.
func (e BackupEvidence) reason() string {
	switch {
	case e.Overdue:
		return "The last backup of " + e.folder() + " that Ori saw is overdue."
	case e.Unknown:
		return "Ori cannot tell whether " + e.folder() + " has a backup."
	default:
		return e.folder() + " has no backup Ori can see."
	}
}

// Keys inside the check's goal-suggestion context.
const (
	backupCheckFolderKey  = "folder"
	backupCheckSettledKey = "settled"
)

// IsBackupCheck reports whether task is the backup check Ori added. The mark is
// the ticket's own, written when Ori made it: never its title, which has more
// than one form and which a person can edit.
func IsBackupCheck(task *Task) bool {
	if task == nil || task.SourceType != TicketSourceGoalSuggestion {
		return false
	}
	reason, _ := task.Context[MissionSuggestionContextKey].(map[string]any)
	return reason["precondition"] == MissionPreconditionBackup && reason["source"] == MissionSuggestionSourceHost
}

func (w *Workspace) hasOpenBackupCheckLocked() bool {
	for i := range w.Tasks {
		if IsBackupCheck(&w.Tasks[i]) && !w.Tasks[i].CanonicalState().Terminal() {
			return true
		}
	}
	return false
}

// backupCheckSettlementLocked is the settlement that stands. One whose own ticket
// is open again, by whichever path, does not: that check is waiting for a person.
func (w *Workspace) backupCheckSettlementLocked() *BackupCheckSettlement {
	if w.BackupCheck == nil {
		return nil
	}
	if idx := w.findTaskIdxLocked(w.BackupCheck.TicketID); idx != -1 && !w.Tasks[idx].CanonicalState().Terminal() {
		return nil
	}
	return w.BackupCheck
}

func (w *Workspace) backupCheckNeededLocked(evidence BackupEvidence) bool {
	return evidence.OwnFolder && !evidence.Fresh && !w.backupCheckSettlementLocked().final()
}

// BackupCheckNeeded is the rule: the workspace has a work folder of its own, Ori
// sees no fresh backup of it, and no person has given their word for one or
// chosen to go on without. It says nothing about whether a ticket is open.
func (w *Workspace) BackupCheckNeeded(evidence BackupEvidence) bool {
	if w == nil {
		return false
	}
	w.mu.RLock()
	defer w.mu.RUnlock()
	return w.backupCheckNeededLocked(evidence)
}

// BackupCheckDue reports whether a goal run adds the check now: it is needed and
// none is open. The dismissed ledger has no say, so a check that was merely
// deleted is due again. The precondition is what the ticket and the prompt say.
func (w *Workspace) BackupCheckDue(evidence BackupEvidence) (MissionPrecondition, bool) {
	if w == nil {
		return MissionPrecondition{}, false
	}
	w.mu.RLock()
	defer w.mu.RUnlock()
	if !w.backupCheckNeededLocked(evidence) || w.hasOpenBackupCheckLocked() {
		return MissionPrecondition{}, false
	}
	titles := evidence.CheckTitles()
	title := titles[0]
	if w.backupCheckSettlementLocked() != nil {
		title = titles[1]
	}
	return MissionPrecondition{
		Kind:               MissionPreconditionBackup,
		Statement:          evidence.reason(),
		SuggestedTitle:     title,
		SuggestedFirstStep: "Check protection.",
		Why:                "A move is easy to undo once. A backup is what saves you after that.",
		Action:             MissionActionCheckProtection,
	}, true
}

// AddBackupCheck adds Ori's check to the Backlog when it is due and returns it,
// or nil when it is not. The rule is asked again inside the store update, so two
// runs that end together leave one check.
func (s *BacklogService) AddBackupCheck(workspaceID, runID string, evidence BackupEvidence, at time.Time) (*Task, error) {
	ws, err := s.store.Get(workspaceID)
	if err != nil {
		return nil, err
	}
	precondition, due := ws.BackupCheckDue(evidence)
	if !due {
		return nil, nil
	}
	suggestion := HostPreconditionSuggestion(precondition)
	reason := TagMissionPrecondition(MissionSuggestionContext(suggestion, runID), precondition, MissionSuggestionSourceHost)
	reason[backupCheckFolderKey] = evidence.folder()
	created, err := s.tickets().createRecord(TicketCreateInput{
		WorkspaceID: workspaceID,
		State:       TicketStateBacklog,
		Title:       suggestion.Title,
		Description: MissionSuggestionDetails(suggestion, runID, at),
		Priority:    MissionSuggestionPriority(suggestion.Priority),
		Source:      TicketSourceGoalSuggestion,
		SourceID:    runID,
		Context:     map[string]any{MissionSuggestionContextKey: reason},
		Actor:       TicketActorSystem,
		guard: func(ws *Workspace) error {
			if _, due := ws.BackupCheckDue(evidence); !due {
				return errBackupCheckNotDue
			}
			return nil
		},
	})
	if errors.Is(err, errBackupCheckNotDue) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	s.publish(EventTaskBacklogCaptured, created.WorkspaceID, created.ID, created)
	s.renderAfterMutation(created.WorkspaceID)
	return &created, nil
}

// settleBackupCheckLocked records on the workspace, and on the ticket, how a
// person settled the check. Callers hold w.mu and have checked the ticket.
func (w *Workspace) settleBackupCheckLocked(task *Task, how string, evidence BackupEvidence, at time.Time) *BackupCheckSettlement {
	reason, _ := task.Context[MissionSuggestionContextKey].(map[string]any)
	folder, _ := reason[backupCheckFolderKey].(string)
	settled := &BackupCheckSettlement{How: how, TicketID: task.ID, SettledAt: at.UTC(), Folder: backupFolderLabel(folder)}
	switch how {
	case BackupSettledOwnWord:
		settled.Sentence = "You said you back " + settled.Folder + " up yourself. Ori has not seen that backup."
	case BackupSettledWithout:
		settled.Sentence = "You chose to go on without a backup."
	case BackupSettledObserved:
		settled.ProviderLabel, settled.CompletedAt, settled.ObservedAt = evidence.ProviderLabel, evidence.CompletedAt, evidence.ObservedAt
		settled.Sentence = "Ori saw a backup of " + settled.Folder + "."
		if evidence.CompletedAt != nil {
			settled.Sentence = "Ori saw a " + strings.TrimSpace(evidence.ProviderLabel+" backup") + " that finished on " +
				evidence.CompletedAt.Local().Format("Jan 2, 2006") + "."
		}
	}
	// An older check settled by a seen backup does not undo a person's word, or
	// their going on without, given on another ticket.
	standing := w.backupCheckSettlementLocked()
	if settled.final() || !standing.final() || standing.TicketID == task.ID {
		w.BackupCheck = settled
	}
	setBackupCheckContext(task, settled)
	return settled
}

// setBackupCheckContext writes on fresh maps: a stored task's maps may be shared
// with copies handed out earlier.
func setBackupCheckContext(task *Task, settled *BackupCheckSettlement) {
	old, _ := task.Context[MissionSuggestionContextKey].(map[string]any)
	reason := maps.Clone(old)
	if reason == nil {
		return
	}
	delete(reason, backupCheckSettledKey)
	if settled != nil {
		var plain map[string]any
		if raw, err := json.Marshal(settled); err == nil && json.Unmarshal(raw, &plain) == nil {
			reason[backupCheckSettledKey] = plain
		}
	}
	task.Context = maps.Clone(task.Context)
	task.Context[MissionSuggestionContextKey] = reason
}

// ticketBackupSettlement is how this ticket was settled, from its own record, so
// an old ticket still says it after the workspace remembers a later one. A ticket
// that is open again says nothing.
func ticketBackupSettlement(task *Task) *BackupCheckSettlement {
	if !IsBackupCheck(task) || !task.CanonicalState().Terminal() {
		return nil
	}
	reason, _ := task.Context[MissionSuggestionContextKey].(map[string]any)
	raw, err := json.Marshal(reason[backupCheckSettledKey])
	if err != nil {
		return nil
	}
	var settled *BackupCheckSettlement
	if json.Unmarshal(raw, &settled) != nil || settled == nil || settled.How == "" {
		return nil
	}
	return settled
}

// noteBackupCheckTransitionLocked keeps the workspace's memory in step with an
// ordinary state change of its check. A person's cancel is going on without a
// backup; a cancel by an agent, a run or the scheduler settles nothing. Any
// reopening clears the settlement that ticket made. It returns the sentence for
// the history.
func (w *Workspace) noteBackupCheckTransitionLocked(task *Task, previous, next TicketState, person bool, at time.Time) string {
	if !IsBackupCheck(task) {
		return ""
	}
	if previous.Terminal() && !next.Terminal() {
		// Only its own: reopening an older check leaves what was settled since.
		if w.BackupCheck != nil && w.BackupCheck.TicketID == task.ID {
			w.BackupCheck = nil
		}
		setBackupCheckContext(task, nil)
		return ""
	}
	if next == TicketStateCancelled && person {
		return w.settleBackupCheckLocked(task, BackupSettledWithout, BackupEvidence{}, at).Sentence
	}
	return ""
}

// BackupCheckSettleInput is one press on the check's ticket.
type BackupCheckSettleInput struct {
	// How is BackupSettledOwnWord or BackupSettledObserved. Going on without a
	// backup is the ordinary Cancel.
	How string
	// Evidence is what the server itself read at the press, for an observed one.
	Evidence  BackupEvidence
	IfVersion int64
}

// SettleBackupCheck closes Ori's backup check as Done on a person's press and
// remembers how. Backlog to Done stays illegal in the workflow table for every
// ticket; this is the one place that closes a ticket from any open state, and it
// refuses every ticket but Ori's check.
func (s *TicketService) SettleBackupCheck(workspaceID, ticketID string, input BackupCheckSettleInput) (*Ticket, error) {
	if input.How != BackupSettledOwnWord && input.How != BackupSettledObserved {
		return nil, invalidTicketField("how", "unknown way to settle a backup check %q", input.How)
	}
	var (
		updated  Task
		previous TicketState
		sentence string
		repeated bool
	)
	err := s.store.Update(workspaceID, func(ws *Workspace) error {
		return mutateTicket(ws, ticketID, func(task *Task) error {
			if !IsBackupCheck(task) {
				return ErrNotBackupCheck
			}
			previous = task.CanonicalState()
			if previous.Terminal() {
				// A second press of the same button is the same answer; anything
				// else was decided meanwhile and is shown, not overwritten.
				if settled := ticketBackupSettlement(task); settled != nil && settled.How == input.How {
					repeated = true
					updated = *task
					return nil
				}
				return ErrTicketVersionConflict
			}
			if err := checkTicketVersion(task, input.IfVersion); err != nil {
				return err
			}
			if input.How == BackupSettledObserved && (!input.Evidence.OwnFolder || !input.Evidence.Fresh || input.Evidence.ObservedAt == nil) {
				return ErrNoFreshBackup
			}
			at := s.clock().UTC()
			sentence = ws.settleBackupCheckLocked(task, input.How, input.Evidence, at).Sentence
			task.applyTicketState(TicketStateDone)
			task.StateHistory = append(task.StateHistory, TicketStateChange{
				From: previous, To: TicketStateDone, Actor: TicketActorUser, Reason: sentence, Timestamp: at,
			})
			task.stampTerminalTimestamps(TicketStateDone, at)
			task.StateRank = nextTicketRankLocked(ws, TicketStateDone)
			task.BacklogRank = 0
			task.AwaitingExecutionIntent = false
			disableTicketSchedule(task)
			touchTicket(task)
			updated = *task
			return nil
		})
	})
	if err != nil {
		return nil, err
	}
	ticket := NewTicket(&updated, updated.WorkspaceID, s.WorkspaceName(updated.WorkspaceID), s.WorkspaceSlug(updated.WorkspaceID))
	if !repeated {
		s.publishTicket(EventTicketStateChanged, ticket, map[string]any{
			"previous_state": string(previous),
			"next_state":     string(TicketStateDone),
			"actor":          TicketActorUser,
			"reason":         sentence,
		})
	}
	return &ticket, nil
}
