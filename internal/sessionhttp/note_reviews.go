package sessionhttp

import (
	"context"
	"net/http"
	"slices"
	"strings"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func (h *Handler) SetNoteReviewRuns(active func(string, string, string) bool, succeeded func(context.Context, string, string, string) bool) {
	h.ticketRunActive, h.ticketRunSucceeded = active, succeeded
}

type reviewNote struct {
	ID          string       `json:"id,omitempty"`
	Name        string       `json:"name,omitempty"`
	Summary     string       `json:"summary,omitempty"`
	Changes     []noteChange `json:"changes,omitempty"`
	Restored    bool         `json:"restored,omitempty"`
	Unavailable bool         `json:"unavailable,omitempty"`
}

type noteReview struct {
	ID      string                  `json:"id"`
	RunID   string                  `json:"run_id"`
	Title   string                  `json:"title"`
	Number  int64                   `json:"number,omitempty"`
	Version int64                   `json:"version"`
	State   workspace.TicketState   `json:"state"`
	Legal   []workspace.TicketState `json:"legal_transitions,omitempty"`
	Notes   []reviewNote            `json:"notes"`
}

// A run can succeed at the provider and still be blocked by the ticket's
// completion checks. Require both outcomes and its own move to Review.
func (h *Handler) reviewableRun(ctx context.Context, t *workspace.Task) bool {
	if t.CanonicalState() != workspace.TicketStateReview || t.Status != workspace.TaskStatusCompleted || len(t.StateHistory) == 0 || len(t.ExecutionHistory) == 0 {
		return false
	}
	move := t.StateHistory[len(t.StateHistory)-1]
	last := t.ExecutionHistory[len(t.ExecutionHistory)-1]
	return move.To == workspace.TicketStateReview && move.Actor == workspace.TicketActorRun && move.RunID == t.CurrentRunID &&
		last.RunID == t.CurrentRunID && last.Status == "success" && h.ticketRunSucceeded != nil &&
		h.ticketRunSucceeded(ctx, t.WorkspaceID, t.ID, t.CurrentRunID)
}

func noteExcerpt(content string) string {
	content = strings.TrimSpace(content)
	count := 0
	for i := range content {
		if count == 280 {
			return strings.TrimSpace(content[:i]) + "…"
		}
		count++
	}
	return content
}

// A later writer (even a failed attempt on another ticket) must not
// substitute new contents for the output the person was asked to review.
func (h *Handler) reviewOutput(ctx context.Context, t *workspace.Task, write workspace.RunNoteWrite, active bool) (*session.WorkspaceNote, *session.ReviewCopy) {
	if write.RunID != t.CurrentRunID && (h.ticketRunSucceeded == nil || !h.ticketRunSucceeded(ctx, t.WorkspaceID, t.ID, write.RunID)) {
		return nil, nil
	}
	note, err := h.store.GetNote(ctx, write.NoteID)
	if err != nil || note == nil || note.ID != write.NoteID || note.WorkspaceID != t.WorkspaceID || write.UpdatedAt.IsZero() {
		return nil, nil
	}
	if active {
		if !note.UpdatedAt.Equal(write.UpdatedAt) {
			return nil, nil
		}
		return note, nil
	}
	kept, err := session.NewSQLiteStore(h.store.DB()).NoteReviewCopy(ctx, note, t.ID, write)
	if err != nil || (!note.UpdatedAt.Equal(write.UpdatedAt) && (kept == nil || !kept.Restored)) {
		return nil, nil
	}
	return note, kept
}

// CanReviewNotes runs inside the ticket transition. It reads the independent
// run and note stores only; never re-enter the locked workspace store.
func (h *Handler) CanReviewNotes(ctx context.Context, t *workspace.Task) bool {
	return len(h.reviewDecision(ctx, t, nil)) > 0
}

func (h *Handler) reviewDecision(ctx context.Context, t *workspace.Task, expectedRestored []string) []*session.WorkspaceNote {
	if !h.reviewableRun(ctx, t) {
		return nil
	}
	var notes []*session.WorkspaceNote
	var restored []string
	for _, write := range t.NoteOutputs() {
		note, kept := h.reviewOutput(ctx, t, write, false)
		if note == nil {
			return nil
		}
		if kept != nil && kept.Restored {
			restored = append(restored, note.ID)
		}
		notes = append(notes, note)
	}
	// A restore is note-local, so the ticket version alone cannot reject
	// a decision from another tab looking at the pre-restore output.
	if !slices.Equal(restored, expectedRestored) {
		return nil
	}
	return notes
}

// TransitionNoteReview serializes acceptance with tool writes. Take note
// locks in stable order before the workspace update lock, as for a save.
// Only keep the versions validated inside a successful Looks good move.
func (h *Handler) TransitionNoteReview(ctx context.Context, service *workspace.TicketService, id, ticketID, runID string, restored []string, input workspace.TicketTransitionInput) (*workspace.Ticket, error) {
	if h.workspaceTaskStore == nil || runID == "" || (input.To != workspace.TicketStateDone && input.To != workspace.TicketStateInProgress) {
		return nil, workspace.ErrTicketVersionConflict
	}
	ws, err := h.workspaceTaskStore.Get(id)
	if err != nil || ws == nil || ws.ID != id {
		return nil, workspace.ErrTicketVersionConflict
	}
	task, err := ws.GetTask(ticketID)
	if err != nil || task.TicketVersion != input.IfVersion || task.CurrentRunID != runID {
		return nil, workspace.ErrTicketVersionConflict
	}
	outputs := task.NoteOutputs()
	var ids []string
	for _, write := range outputs {
		ids = append(ids, strings.TrimSpace(write.NoteID))
	}
	slices.Sort(ids)
	for _, noteID := range slices.Compact(ids) {
		defer session.LockNoteWrite(noteID)()
	}
	var notes []*session.WorkspaceNote
	input.NoteReview = func(live *workspace.Task) bool {
		if live.WorkspaceID != id || live.CurrentRunID != runID || !slices.Equal(outputs, live.NoteOutputs()) {
			return false
		}
		notes = h.reviewDecision(ctx, live, restored)
		return len(notes) > 0
	}
	ticket, err := service.Transition(id, ticketID, input)
	if err == nil && input.To == workspace.TicketStateDone {
		// A bookkeeping failure cannot undo a committed decision. Fail closed:
		// a later rewrite without proof gets an ordinary review, not a restore.
		if keepErr := session.NewSQLiteStore(h.store.DB()).KeepApprovedNotes(context.WithoutCancel(ctx), notes); keepErr != nil {
			logger.Warn("Could not keep approved notes", logger.Fields{"ticket_id": ticketID, "error": keepErr})
		}
	}
	return ticket, err
}

// HandleNoteReviews projects only this workspace's output notes, not input
// links or descendant tickets. Ticket APIs and run context remain body-free.
func (h *Handler) HandleNoteReviews(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("studioID")
	if h.workspaceTaskStore == nil || h.store == nil {
		orihttp.InternalError(w, "Note reviews unavailable")
		return
	}
	ws, err := h.workspaceTaskStore.Get(id)
	if err != nil || ws == nil || ws.ID != id || ws.Status == workspace.StatusTrashed || ws.Status == workspace.StatusMissing {
		orihttp.NotFound(w, "Workspace not found")
		return
	}
	items := []noteReview{}
	running := false
	for i := range ws.Tasks {
		t := &ws.Tasks[i]
		if t.WorkspaceID != id || t.CurrentRunID == "" {
			continue
		}
		active := t.CanonicalState() == workspace.TicketStateInProgress && h.ticketRunActive != nil && h.ticketRunActive(id, t.ID, t.CurrentRunID)
		running = running || active
		outputs := t.NoteOutputs()
		if len(outputs) == 0 || (!active && !h.reviewableRun(r.Context(), t)) {
			continue
		}
		entry := noteReview{ID: t.ID, RunID: t.CurrentRunID, Title: t.Description, Number: t.TicketNumber, Version: t.TicketVersion, State: t.CanonicalState()}
		if !active {
			entry.Legal = workspace.LegalTicketTransitions(entry.State)
		}
		for _, write := range outputs {
			note, kept := h.reviewOutput(r.Context(), t, write, active)
			if note == nil {
				entry.Legal = nil
				entry.Notes = append(entry.Notes, reviewNote{Unavailable: true})
				continue
			}
			item := reviewNote{ID: note.ID, Name: note.Name}
			if !active {
				item.Summary = noteExcerpt(note.Content)
				if kept != nil {
					item.Restored = kept.Restored
					item.Changes = noteChanges(kept.Kept, session.VersionOf(note))
				}
			}
			entry.Notes = append(entry.Notes, item)
		}
		items = append(items, entry)
	}
	w.Header().Set("Cache-Control", "no-store")
	orihttp.WriteJSON(w, map[string]any{"workspace_id": id, "tickets": items, "running": running})
}
