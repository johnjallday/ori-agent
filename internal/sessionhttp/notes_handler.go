package sessionhttp

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/vaultref"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// HandleNotes routes requests to /api/notes.
func (h *Handler) HandleNotes(w http.ResponseWriter, r *http.Request) {
	// Check if there's an ID in the path (e.g., /api/notes/{id})
	path := strings.TrimPrefix(r.URL.Path, "/api/notes")
	path = strings.TrimPrefix(path, "/")

	// Handle search endpoints
	if path == "search" {
		h.searchNotes(w, r)
		return
	}
	if path == "search/headings" {
		h.searchHeadings(w, r)
		return
	}

	if path != "" && !strings.Contains(path, "/") {
		// This is a request for a specific note
		h.handleNote(w, r, path)
		return
	}

	// /api/notes/{id}/backlinks
	if parts := strings.SplitN(path, "/", 3); len(parts) == 2 && parts[1] == "backlinks" {
		h.getBacklinks(w, r, parts[0])
		return
	}

	// Handle collection-level requests
	switch r.Method {
	case http.MethodPost:
		h.createNote(w, r)
	default:
		_ = orihttp.RespondMethodNotAllowed(w)
	}
}

// HandleWorkspaceNotes routes requests to /api/workspaces/{id}/notes.
func (h *Handler) HandleWorkspaceNotes(w http.ResponseWriter, r *http.Request) {
	// Extract workspace ID from path
	path := r.URL.Path
	path = strings.TrimPrefix(path, "/api/workspaces/")
	path = strings.TrimPrefix(path, "/api/folders/") // Legacy support

	// Path should be "{workspace_id}/notes" or "{workspace_id}/notes/{note_id}"
	parts := strings.Split(path, "/")
	if len(parts) < 2 || parts[1] != "notes" {
		_ = orihttp.RespondBadRequest(w, "Invalid path")
		return
	}

	workspaceID := parts[0]

	// If there's a note ID, route to specific note handler
	if len(parts) > 2 && parts[2] != "" {
		h.handleNote(w, r, parts[2])
		return
	}

	// Handle workspace notes collection
	switch r.Method {
	case http.MethodGet:
		h.listNotesByWorkspace(w, r, workspaceID)
	case http.MethodPost:
		h.createNoteInWorkspace(w, r, workspaceID)
	default:
		_ = orihttp.RespondMethodNotAllowed(w)
	}
}

// handleNote handles requests for a specific note.
func (h *Handler) handleNote(w http.ResponseWriter, r *http.Request, id string) {
	switch r.Method {
	case http.MethodGet:
		h.getNote(w, r, id)
	case http.MethodPut:
		h.updateNote(w, r, id)
	case http.MethodPatch:
		h.updateNote(w, r, id)
	case http.MethodDelete:
		h.deleteNote(w, r, id)
	default:
		_ = orihttp.RespondMethodNotAllowed(w)
	}
}

// createNote handles POST /api/notes.
func (h *Handler) createNote(w http.ResponseWriter, r *http.Request) {
	var req struct {
		WorkspaceID string   `json:"workspace_id"`
		Name        string   `json:"name"`
		Content     string   `json:"content"`
		Tags        []string `json:"tags,omitempty"`
	}

	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	if req.WorkspaceID == "" {
		_ = orihttp.RespondBadRequest(w, "workspace_id is required")
		return
	}
	tags, err := agentworkspace.ValidateWorkspaceTags(req.Tags)
	if err != nil {
		_ = orihttp.RespondBadRequest(w, err.Error())
		return
	}
	if _, err := h.requireWorkspace(r.Context(), req.WorkspaceID); err != nil {
		switch {
		case errors.Is(err, session.ErrWorkspaceNotFound):
			_ = orihttp.RespondNotFound(w, "Workspace not found")
		default:
			_ = orihttp.RespondInternalError(w, "Failed to validate workspace")
		}
		return
	}

	if req.Name == "" {
		req.Name = "Untitled Note"
	}

	now := time.Now()
	note := &session.WorkspaceNote{
		ID:          uuid.New().String(),
		WorkspaceID: req.WorkspaceID,
		Name:        req.Name,
		Content:     req.Content,
		Tags:        tags,
		CreatedAt:   now,
		UpdatedAt:   now,
	}

	if err := h.store.CreateNote(r.Context(), note); err != nil {
		if err == session.ErrWorkspaceNotFound {
			_ = orihttp.RespondNotFound(w, "Workspace not found")
			return
		}
		logger.Error("Failed to create note", logger.Fields{"error": err})
		_ = orihttp.RespondInternalError(w, "Failed to create note")
		return
	}

	// Sync note to workspace folder as a markdown file
	h.syncNoteToFile(note)
	h.publishNoteCreated(note.WorkspaceID, note.ID)

	logger.Info("Note created", logger.Fields{"id": note.ID, "workspace_id": req.WorkspaceID, "name": req.Name})

	_ = orihttp.RespondCreated(w, map[string]any{
		"success": true,
		"note":    note,
	})
}

// createNoteInWorkspace handles POST /api/workspaces/{id}/notes.
func (h *Handler) createNoteInWorkspace(w http.ResponseWriter, r *http.Request, workspaceID string) {
	var req struct {
		Name     string              `json:"name"`
		Content  string              `json:"content"`
		Tags     []string            `json:"tags,omitempty"`
		VaultRef *vaultref.Reference `json:"vault_reference,omitempty"`
	}

	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	if req.Name == "" {
		req.Name = "Untitled Note"
	}
	tags, err := agentworkspace.ValidateWorkspaceTags(req.Tags)
	if err != nil {
		_ = orihttp.RespondBadRequest(w, err.Error())
		return
	}
	if _, err := h.requireWorkspace(r.Context(), workspaceID); err != nil {
		switch {
		case errors.Is(err, session.ErrWorkspaceNotFound):
			_ = orihttp.RespondNotFound(w, "Workspace not found")
		default:
			_ = orihttp.RespondInternalError(w, "Failed to validate workspace")
		}
		return
	}

	now := time.Now()
	note := &session.WorkspaceNote{
		ID:          uuid.New().String(),
		WorkspaceID: workspaceID,
		Name:        req.Name,
		Content:     req.Content,
		Tags:        tags,
		VaultRef:    vaultref.Normalize(req.VaultRef),
		CreatedAt:   now,
		UpdatedAt:   now,
	}

	if err := h.store.CreateNote(r.Context(), note); err != nil {
		if err == session.ErrWorkspaceNotFound {
			_ = orihttp.RespondNotFound(w, "Workspace not found")
			return
		}
		logger.Error("Failed to create note", logger.Fields{"error": err})
		_ = orihttp.RespondInternalError(w, "Failed to create note")
		return
	}

	// Sync note to workspace folder as a markdown file
	h.syncNoteToFile(note)
	h.publishNoteCreated(note.WorkspaceID, note.ID)

	logger.Info("Note created", logger.Fields{"id": note.ID, "workspace_id": workspaceID, "name": req.Name})

	_ = orihttp.RespondCreated(w, map[string]any{
		"success": true,
		"note":    note,
	})
}

// publishNoteCreated emits a note.created event after a note is persisted. It
// is consumed by the onboarding progression detector (Tier 2 "write a note").
// No-op when the event bus is not configured.
func (h *Handler) publishNoteCreated(workspaceID, noteID string) {
	if h == nil || h.eventBus == nil {
		return
	}
	h.eventBus.Publish(agentworkspace.Event{
		Type:        agentworkspace.EventNoteCreated,
		WorkspaceID: strings.TrimSpace(workspaceID),
		Source:      "api",
		Data:        map[string]any{"note_id": noteID},
	})
}

// getNote handles GET /api/notes/{id}.
func (h *Handler) getNote(w http.ResponseWriter, r *http.Request, id string) {
	note, err := h.store.GetNote(r.Context(), id)
	if err == session.ErrNoteNotFound {
		_ = orihttp.RespondNotFound(w, "Note not found")
		return
	}
	if err != nil {
		// Don't log context canceled errors - these are normal when requests are aborted
		if !errors.Is(err, context.Canceled) {
			logger.Error("Failed to get note", logger.Fields{"id": id, "error": err})
		}
		_ = orihttp.RespondInternalError(w, "Failed to get note")
		return
	}

	orihttp.WriteJSON(w, note)
}

// updateNote handles PUT/PATCH /api/notes/{id}.
func (h *Handler) updateNote(w http.ResponseWriter, r *http.Request, id string) {
	note, err := h.store.GetNote(r.Context(), id)
	if err == session.ErrNoteNotFound {
		_ = orihttp.RespondNotFound(w, "Note not found")
		return
	}
	if err != nil {
		_ = orihttp.RespondInternalError(w, "Failed to get note")
		return
	}

	var req struct {
		Name        *string             `json:"name,omitempty"`
		Content     *string             `json:"content,omitempty"`
		WorkspaceID *string             `json:"workspace_id,omitempty"`
		Tags        *[]string           `json:"tags,omitempty"`
		VaultRef    *vaultref.Reference `json:"vault_reference,omitempty"`
	}

	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	// Track old name for file rename
	oldName := note.Name

	// Apply partial updates
	if req.Name != nil {
		note.Name = *req.Name
	}
	if req.Content != nil {
		note.Content = *req.Content
	}
	if req.WorkspaceID != nil {
		note.WorkspaceID = *req.WorkspaceID
	}
	if req.Tags != nil {
		tags, err := agentworkspace.ValidateWorkspaceTags(*req.Tags)
		if err != nil {
			_ = orihttp.RespondBadRequest(w, err.Error())
			return
		}
		note.Tags = tags
	}
	if req.VaultRef != nil {
		note.VaultRef = vaultref.Normalize(req.VaultRef)
	}
	note.UpdatedAt = time.Now()

	if err := h.store.UpdateNote(r.Context(), note); err != nil {
		logger.Error("Failed to update note", logger.Fields{"id": id, "error": err})
		_ = orihttp.RespondInternalError(w, "Failed to update note")
		return
	}

	// Sync updated note to workspace folder
	h.syncNoteToFileAfterRename(note, oldName)

	logger.Info("Note updated", logger.Fields{"id": id})

	orihttp.WriteJSON(w, map[string]any{
		"success": true,
		"note":    note,
	})
}

// deleteNote handles DELETE /api/notes/{id}.
func (h *Handler) deleteNote(w http.ResponseWriter, r *http.Request, id string) {
	// Get note before deleting so we can remove the file
	note, _ := h.store.GetNote(r.Context(), id)

	err := h.store.DeleteNote(r.Context(), id)
	if err == session.ErrNoteNotFound {
		_ = orihttp.RespondNotFound(w, "Note not found")
		return
	}
	if err != nil {
		logger.Error("Failed to delete note", logger.Fields{"id": id, "error": err})
		_ = orihttp.RespondInternalError(w, "Failed to delete note")
		return
	}

	// Remove the note file from the workspace folder
	if note != nil {
		h.deleteNoteFile(note)
	}

	logger.Info("Note deleted", logger.Fields{"id": id})

	orihttp.RespondNoContent(w)
}

// listNotesByWorkspace handles GET /api/workspaces/{id}/notes.
func (h *Handler) listNotesByWorkspace(w http.ResponseWriter, r *http.Request, workspaceID string) {
	// Find searches recorded titles only. Opening it must not hydrate files or
	// silently fall back to the capped global search.
	if r.URL.Query().Has("title") {
		if _, err := h.store.GetWorkspace(r.Context(), workspaceID); err != nil {
			if errors.Is(err, session.ErrWorkspaceNotFound) {
				_ = orihttp.RespondNotFound(w, "Workspace not found")
			} else {
				_ = orihttp.RespondInternalError(w, "Workspace unavailable")
			}
			return
		}
		notes, err := h.store.ListNotesByWorkspace(r.Context(), workspaceID)
		if err != nil {
			_ = orihttp.RespondInternalError(w, "Workspace notes unavailable")
			return
		}
		term := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("title")))
		matches := make([]map[string]string, 0)
		for _, n := range notes {
			if strings.Contains(strings.ToLower(n.Name), term) {
				matches = append(matches, map[string]string{"id": n.ID, "name": n.Name})
			}
		}
		orihttp.WriteJSON(w, map[string]any{"notes": matches})
		return
	}
	if imported, err := h.importWorkspaceNoteFilesForWorkspace(r.Context(), workspaceID); err != nil {
		logger.Warn("Failed to hydrate workspace note files", logger.Fields{
			"workspace_id": workspaceID,
			"error":        err,
		})
	} else if imported > 0 {
		logger.Info("Hydrated workspace note files", logger.Fields{
			"workspace_id": workspaceID,
			"count":        imported,
		})
	}

	notes, err := h.store.ListNotesByWorkspace(r.Context(), workspaceID)
	if err != nil {
		// Don't log context canceled - it's normal when client disconnects
		if errors.Is(err, context.Canceled) {
			return
		}
		logger.Error("Failed to list notes", logger.Fields{"workspace_id": workspaceID, "error": err})
		_ = orihttp.RespondInternalError(w, "Failed to list notes")
		return
	}

	orihttp.WriteJSON(w, map[string]any{
		"notes": notes,
	})
}

// searchNotes handles GET /api/notes/search.
func (h *Handler) searchNotes(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query().Get("q")
	if query == "" {
		orihttp.WriteJSON(w, map[string]any{
			"notes": []session.NoteSearchResult{},
		})
		return
	}

	notes, err := h.store.SearchNotes(r.Context(), query, 50)
	if err != nil {
		logger.Error("Failed to search notes", logger.Fields{"query": query, "error": err})
		_ = orihttp.RespondInternalError(w, "Failed to search notes")
		return
	}

	orihttp.WriteJSON(w, map[string]any{
		"notes": notes,
	})
}

// getBacklinks handles GET /api/notes/{id}/backlinks.
// Returns notes that link to {id} via wikilinks, with a context snippet for each.
func (h *Handler) getBacklinks(w http.ResponseWriter, r *http.Request, noteID string) {
	if r.Method != http.MethodGet {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}
	noteID = strings.TrimSpace(noteID)
	if noteID == "" {
		_ = orihttp.RespondBadRequest(w, "note id is required")
		return
	}

	results, err := h.store.SearchBacklinks(r.Context(), noteID, 50)
	if err != nil {
		logger.Error("Failed to search backlinks", logger.Fields{"note_id": noteID, "error": err})
		_ = orihttp.RespondInternalError(w, "Failed to load backlinks")
		return
	}

	orihttp.WriteJSON(w, map[string]any{
		"backlinks": results,
	})
}

// searchHeadings handles GET /api/notes/search/headings.
// Returns matching headings across all notes for use in the global search palette.
func (h *Handler) searchHeadings(w http.ResponseWriter, r *http.Request) {
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(query) < 2 {
		_ = orihttp.RespondBadRequest(w, "query must be at least 2 characters")
		return
	}

	headings, err := h.store.SearchHeadings(r.Context(), query, 50)
	if err != nil {
		logger.Error("Failed to search headings", logger.Fields{"query": query, "error": err})
		_ = orihttp.RespondInternalError(w, "Failed to search headings")
		return
	}

	orihttp.WriteJSON(w, map[string]any{
		"headings": headings,
	})
}

// HandleBulkDeleteNotes handles DELETE /api/notes/bulk
// Deletes multiple notes at once
func (h *Handler) HandleBulkDeleteNotes(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}

	var req struct {
		NoteIDs []string `json:"note_ids"`
	}

	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	if len(req.NoteIDs) == 0 {
		_ = orihttp.RespondBadRequest(w, "note_ids is required")
		return
	}

	successCount := 0
	failedCount := 0
	var errors []string

	for _, noteID := range req.NoteIDs {
		// Get note before deleting so we can remove the file
		note, _ := h.store.GetNote(r.Context(), noteID)

		err := h.store.DeleteNote(r.Context(), noteID)
		if err != nil {
			failedCount++
			errors = append(errors, noteID+": "+err.Error())
			continue
		}
		successCount++

		// Remove the note file from the workspace folder
		if note != nil {
			h.deleteNoteFile(note)
		}
	}

	logger.Info("Bulk delete notes completed", logger.Fields{
		"success_count": successCount,
		"failed_count":  failedCount,
	})

	orihttp.WriteJSON(w, map[string]any{
		"success":       true,
		"message":       "Bulk delete completed",
		"success_count": successCount,
		"failed_count":  failedCount,
		"errors":        errors,
	})
}
