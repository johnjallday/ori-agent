package sessionhttp

import (
	"net/http"
	"slices"
	"strings"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func (h *Handler) SetTicketRunActive(active func(workspaceID, ticketID, runID string) bool) {
	h.ticketRunActive = active
}

type reviewNote struct {
	ID          string `json:"id,omitempty"`
	Name        string `json:"name,omitempty"`
	Summary     string `json:"summary,omitempty"`
	UpdatedAt   string `json:"updated_at,omitempty"`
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
// completion checks. Require its recorded outcome and its own move to Review.
func reviewableRun(t *workspace.Task) bool {
	if t.CanonicalState() != workspace.TicketStateReview || t.Status != workspace.TaskStatusCompleted || len(t.StateHistory) == 0 || len(t.ExecutionHistory) == 0 {
		return false
	}
	move := t.StateHistory[len(t.StateHistory)-1]
	last := t.ExecutionHistory[len(t.ExecutionHistory)-1]
	return move.To == workspace.TicketStateReview && move.Actor == workspace.TicketActorRun && move.RunID == t.CurrentRunID &&
		last.RunID == t.CurrentRunID && last.Status == "success"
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

// HandleNoteReviews projects only this workspace's output notes, not input
// links or descendant tickets. Ticket APIs and run context remain body-free.
func (h *Handler) HandleNoteReviews(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("studioID")
	if h.workspaceTaskStore == nil || h.store == nil {
		orihttp.InternalError(w, "Note reviews unavailable")
		return
	}
	ws, err := h.workspaceTaskStore.Get(id)
	if err != nil || ws == nil || ws.ID != id {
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
		if t.RunNotes == nil || t.RunNotes.RunID != t.CurrentRunID || (!active && !reviewableRun(t)) {
			continue
		}
		entry := noteReview{ID: t.ID, RunID: t.CurrentRunID, Title: t.Description, Number: t.TicketNumber, Version: t.TicketVersion, State: t.CanonicalState()}
		if !active {
			entry.Legal = workspace.LegalTicketTransitions(entry.State)
		}
		for _, noteID := range t.RunNotes.NoteIDs {
			if !slices.Contains(t.LinkedNoteIDs, noteID) {
				continue
			}
			note, err := h.store.GetNote(r.Context(), noteID)
			if err != nil || note == nil || note.ID != noteID || note.WorkspaceID != id {
				entry.Notes = append(entry.Notes, reviewNote{Unavailable: true})
				continue
			}
			item := reviewNote{ID: note.ID, Name: note.Name}
			if !active {
				item.Summary = noteExcerpt(note.Content)
				item.UpdatedAt = note.UpdatedAt.UTC().Format(time.RFC3339Nano)
			}
			entry.Notes = append(entry.Notes, item)
		}
		if len(entry.Notes) > 0 {
			items = append(items, entry)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	orihttp.WriteJSON(w, map[string]any{"workspace_id": id, "tickets": items, "running": running})
}
