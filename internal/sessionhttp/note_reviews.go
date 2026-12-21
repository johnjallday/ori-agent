package sessionhttp

import (
	"context"
	"net/http"
	"strings"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func (h *Handler) SetNoteReviewRuns(active func(string, string, string) bool, succeeded func(context.Context, string, string, string) bool) {
	h.ticketRunActive, h.ticketRunSucceeded = active, succeeded
}

type reviewNote struct {
	ID          string `json:"id,omitempty"`
	Name        string `json:"name,omitempty"`
	Summary     string `json:"summary,omitempty"`
	Unavailable bool   `json:"unavailable,omitempty"`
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
func (h *Handler) reviewOutput(ctx context.Context, t *workspace.Task, write workspace.RunNoteWrite, active bool) reviewNote {
	if write.RunID != t.CurrentRunID && (h.ticketRunSucceeded == nil || !h.ticketRunSucceeded(ctx, t.WorkspaceID, t.ID, write.RunID)) {
		return reviewNote{Unavailable: true}
	}
	note, err := h.store.GetNote(ctx, write.NoteID)
	if err != nil || note == nil || note.ID != write.NoteID || note.WorkspaceID != t.WorkspaceID || write.UpdatedAt.IsZero() || !note.UpdatedAt.Equal(write.UpdatedAt) {
		return reviewNote{Unavailable: true}
	}
	item := reviewNote{ID: note.ID, Name: note.Name}
	if !active {
		item.Summary = noteExcerpt(note.Content)
	}
	return item
}

// CanReviewNotes runs inside the ticket transition. It reads the independent
// run and note stores only; never re-enter the locked workspace store.
func (h *Handler) CanReviewNotes(ctx context.Context, t *workspace.Task) bool {
	if !h.reviewableRun(ctx, t) {
		return false
	}
	outputs := t.NoteOutputs()
	for _, write := range outputs {
		if h.reviewOutput(ctx, t, write, false).Unavailable {
			return false
		}
	}
	return len(outputs) > 0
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
			note := h.reviewOutput(r.Context(), t, write, active)
			if note.Unavailable {
				entry.Legal = nil
			}
			entry.Notes = append(entry.Notes, note)
		}
		items = append(items, entry)
	}
	w.Header().Set("Cache-Control", "no-store")
	orihttp.WriteJSON(w, map[string]any{"workspace_id": id, "tickets": items, "running": running})
}
