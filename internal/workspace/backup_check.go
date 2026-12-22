package workspace

import (
	"context"
	"errors"
	"strings"
	"time"
)

// Ori's backup check: the ticket a goal run puts first in Backlog while Ori sees
// no fresh backup of a workspace's own work folder.
//
// The rule lives here once, so a goal run and a request ask the same question.
// It reads nothing itself: the caller hands it the workspace's Protection fact as
// BackupEvidence.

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
}

// BackupEvidenceReader reads a workspace's stored evidence. It starts no provider
// read and no look at the disk. An error means Ori could not even tell whether
// the workspace has a folder of its own.
type BackupEvidenceReader func(ctx context.Context, workspaceID string) (BackupEvidence, error)

// backupCheckFolderMax keeps a very long folder name inside a ticket title.
const backupCheckFolderMax = 200

func (e BackupEvidence) folder() string {
	name := strings.Join(strings.Fields(e.Folder), " ")
	if name == "" {
		return "this folder"
	}
	if runes := []rune(name); len(runes) > backupCheckFolderMax {
		name = string(runes[:backupCheckFolderMax-1]) + "…"
	}
	return name
}

// CheckTitle is the title the check has for this folder.
func (e BackupEvidence) CheckTitle() string {
	return "Check that " + e.folder() + " has a backup"
}

// CheckTitles are every title Ori may give the check for this folder. A manager's
// item with one of them is Ori's ticket under another name.
func (e BackupEvidence) CheckTitles() []string { return []string{e.CheckTitle()} }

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

// BackupCheckDue is the rule: a goal run adds the check when the workspace has a
// work folder of its own, Ori sees no fresh backup of it, and no check is open.
// The dismissed ledger has no say, so a check that was merely deleted is due
// again. The precondition is what the ticket and the run's prompt say.
func (w *Workspace) BackupCheckDue(evidence BackupEvidence) (MissionPrecondition, bool) {
	if w == nil {
		return MissionPrecondition{}, false
	}
	w.mu.RLock()
	defer w.mu.RUnlock()
	if !evidence.OwnFolder || evidence.Fresh || w.hasOpenBackupCheckLocked() {
		return MissionPrecondition{}, false
	}
	return MissionPrecondition{
		Kind:               MissionPreconditionBackup,
		Statement:          evidence.reason(),
		SuggestedTitle:     evidence.CheckTitle(),
		SuggestedFirstStep: "Check protection.",
		Why:                "A move is easy to undo once. A backup is what saves you after that.",
		Action:             MissionActionCheckProtection,
	}, true
}

// errBackupCheckNotDue stops a creation whose reason went away meanwhile.
var errBackupCheckNotDue = errors.New("the backup check is not due")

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
	created, err := s.tickets().createRecord(TicketCreateInput{
		WorkspaceID: workspaceID,
		State:       TicketStateBacklog,
		Title:       suggestion.Title,
		Description: MissionSuggestionDetails(suggestion, runID, at),
		Priority:    MissionSuggestionPriority(suggestion.Priority),
		Source:      TicketSourceGoalSuggestion,
		SourceID:    runID,
		Context: map[string]any{
			MissionSuggestionContextKey: TagMissionPrecondition(MissionSuggestionContext(suggestion, runID), precondition, MissionSuggestionSourceHost),
		},
		Actor: TicketActorSystem,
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
