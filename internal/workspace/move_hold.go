package workspace

import (
	"context"
	"strings"

	"github.com/johnjallday/ori-agent/internal/logger"
)

// The hold on a ticket's move: while the backup rule says the check is needed
// (BackupCheckNeeded), Ori runs no ticket's move in that workspace. One answer
// says so, here beside the rule, and the press, the move's own read and the
// ticket list all ask it. Nothing else is held: a move by hand, Files' Undo, a
// ticket that changes lists only, and a ticket's start or run go on as before.

// MoveHold is whether a workspace's ticket moves are held, why, and the open
// check that settles it. It holds no path.
type MoveHold struct {
	Held bool `json:"held"`
	// Sentence is the Protection sentence from the read that decided the hold,
	// ending in a full stop.
	Sentence string `json:"sentence,omitempty"`
	// Unread marks a hold from a read that failed. No goal run offers a check
	// while that read fails, so nothing may promise one.
	Unread bool `json:"unread,omitempty"`
	// Check is the workspace's open backup check. A hold has none when the check
	// was never offered, was deleted, was closed without a word, or was settled by
	// a backup that is overdue now: the next goal run offers it again.
	Check *MoveHoldCheck `json:"check,omitempty"`
}

// MoveHoldCheck names the open check a held ticket leads to.
type MoveHoldCheck struct {
	WorkspaceID string `json:"workspace_id"`
	ID          string `json:"id"`
	Number      string `json:"number,omitempty"` // "#3"
}

// moveHoldUnread is what a hold says when the read itself failed.
const moveHoldUnread = "Ori cannot tell whether this folder has a backup."

// backupWordStands reports a person's word for a backup, or their going on
// without one: no evidence can change the answer, so none is read.
func (w *Workspace) backupWordStands() bool {
	w.mu.RLock()
	defer w.mu.RUnlock()
	return w.backupCheckSettlementLocked().final()
}

// openBackupCheck is the workspace's open check, the first as the Backlog has it.
func (w *Workspace) openBackupCheck() *MoveHoldCheck {
	w.mu.RLock()
	defer w.mu.RUnlock()
	for i := range w.Tasks {
		if task := &w.Tasks[i]; IsBackupCheck(task) && !task.CanonicalState().Terminal() {
			return &MoveHoldCheck{WorkspaceID: w.ID, ID: task.ID, Number: FormatTicketNumber(task.TicketNumber)}
		}
	}
	return nil
}

// HoldsMove reports a ticket whose move a hold would stop: a move ticket that is
// open, has not moved, and whose stored move Ori can run.
func HoldsMove(task *Task) bool {
	move := ticketMoveOf(task)
	return move != nil && move.Done == nil && move.Cannot == "" && !task.CanonicalState().Terminal()
}

// hasHoldableMove reports whether any ticket here has a move a hold would stop.
func (w *Workspace) hasHoldableMove() bool {
	w.mu.RLock()
	defer w.mu.RUnlock()
	for i := range w.Tasks {
		if HoldsMove(&w.Tasks[i]) {
			return true
		}
	}
	return false
}

// ReadMoveHold is the one answer. ws is the workspace that holds the ticket: the
// check and its settlement are that workspace's, never the folder record's. It
// reads stored evidence only, and none at all when a person's word stands. A
// server with no reader offers no check anywhere, so it holds nothing; a read
// that fails is no fresh backup, so it holds.
func ReadMoveHold(ctx context.Context, ws *Workspace, read BackupEvidenceReader) MoveHold {
	if ws == nil || read == nil || ws.backupWordStands() {
		return MoveHold{}
	}
	evidence, err := read(ctx, ws.ID)
	if err != nil {
		logger.Warn("Backup evidence unavailable; ticket moves are held", logger.Fields{"workspace_id": ws.ID, "error": err})
		return MoveHold{Held: true, Sentence: moveHoldUnread, Unread: true, Check: ws.openBackupCheck()}
	}
	if !ws.BackupCheckNeeded(evidence) {
		return MoveHold{}
	}
	return MoveHold{Held: true, Sentence: evidence.holdSentence(), Check: ws.openBackupCheck()}
}

// holdSentence is the Protection sentence the read gave. Where that read gave
// none, because its sentence would call the folder protected while the rule still
// holds, it is what the check's own ticket says.
func (e BackupEvidence) holdSentence() string {
	sentence := strings.TrimSpace(e.Sentence)
	if sentence == "" {
		sentence = e.reason()
	}
	if !strings.HasSuffix(sentence, ".") {
		sentence += "."
	}
	return sentence
}

// MoveHolds answers for many tickets, reading at most once per workspace and
// only where an answer can depend on the read.
type MoveHolds struct {
	ctx   context.Context
	store Store
	read  BackupEvidenceReader
	known map[string]*MoveHold
}

// MoveHolds starts one answer's worth of holds over this service's workspaces.
func (s *TicketService) MoveHolds(ctx context.Context, read BackupEvidenceReader) *MoveHolds {
	return &MoveHolds{ctx: ctx, store: s.store, read: read, known: map[string]*MoveHold{}}
}

func (m *MoveHolds) of(workspaceID string) *MoveHold {
	if hold, ok := m.known[workspaceID]; ok {
		return hold
	}
	var hold *MoveHold
	if ws, err := m.store.Get(workspaceID); err == nil && ws != nil && ws.hasHoldableMove() {
		if answer := ReadMoveHold(m.ctx, ws, m.read); answer.Held {
			hold = &answer
		}
	}
	m.known[workspaceID] = hold
	return hold
}

// Mark writes the hold on a ticket: on a move ticket it would stop, and on the
// open check while it holds one. Every other ticket is left as it is, unread.
func (m *MoveHolds) Mark(ticket *Ticket) {
	if m == nil || m.read == nil || ticket == nil || ticket.State.Terminal() {
		return
	}
	switch {
	case ticket.Kind == TicketKindMove && ticket.Move != nil && !ticket.Move.ran && ticket.Move.Cannot == "":
		ticket.Hold = m.of(ticket.OwningWorkspaceID)
	case ticket.BackupCheck:
		ticket.HoldsMoves = m.of(ticket.OwningWorkspaceID) != nil
	}
}
