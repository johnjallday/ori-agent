package sessionhttp

import (
	"context"
	"encoding/json"
	"io"
	"net/http"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type restoreNoteRequest struct {
	TicketID string `json:"ticket_id"`
	Version  int64  `json:"version"`
	RunID    string `json:"run_id"`
	NoteID   string `json:"note_id"`
}

// RestoreNoteReview accepts identifiers only. The browser cannot supply a
// name, contents, workspace, file path, or the version to put back.
func (h *Handler) RestoreNoteReview(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req restoreNoteRequest
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	d.DisallowUnknownFields()
	if d.Decode(&req) != nil || d.Decode(new(any)) != io.EOF || !isNoteRef(req.NoteID) || req.Version <= 0 || req.RunID == "" || req.TicketID == "" {
		orihttp.BadRequest(w, "Choose a note to put back.")
		return
	}
	if err := h.restoreNoteReview(r.Context(), r.PathValue("studioID"), req); err != nil {
		_ = orihttp.RespondConflict(w, "Could not put this note back. Check the note and its file before trying again.")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) restoreNoteReview(ctx context.Context, id string, req restoreNoteRequest) error {
	stale := workspace.ErrTicketVersionConflict
	if h.workspaceTaskStore == nil || h.store == nil || h.workspaceStore == nil || id == "" {
		return stale
	}
	defer session.LockNoteWrite(req.NoteID)()
	// Serialize with ticket Update through the note commit, without saving
	// any ticket mutation (not even a transition back into Review).
	defer h.workspaceTaskStore.Lock(id)()
	ws, err := h.workspaceTaskStore.Get(id)
	if err != nil || ws == nil || ws.ID != id || ws.Status == workspace.StatusMissing || ws.Status == workspace.StatusTrashed {
		return stale
	}
	task, err := ws.GetTask(req.TicketID)
	if err != nil || task.WorkspaceID != id || task.TicketVersion != req.Version || task.CurrentRunID != req.RunID || !h.reviewableRun(ctx, task) {
		return stale
	}
	for _, write := range task.NoteOutputs() {
		if write.NoteID != req.NoteID {
			continue
		}
		note, kept := h.reviewOutput(ctx, task, write, false)
		if note == nil || kept == nil || kept.Restored || ctx.Err() != nil {
			return stale
		}
		return session.NewSQLiteStore(h.store.DB()).RestoreReviewNote(context.WithoutCancel(ctx), h.workspaceStore, note, task, write, kept.Kept)
	}
	return stale
}
