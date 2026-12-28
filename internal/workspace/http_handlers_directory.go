package workspace

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
)

// CreateDirectoryRequest represents the request to create a directory reference
type CreateDirectoryRequest struct {
	Name string `json:"name"`
	Path string `json:"path"`
	// SelectionToken stands in for Path: a folder the folder-picker endpoint
	// accepted for this workspace (a checked typed path). The server resolves
	// it, and Name defaults to the folder's own name.
	SelectionToken string  `json:"selection_token,omitempty"`
	X              float64 `json:"x"`
	Y              float64 `json:"y"`
	// Access asks for more than reading: "write" lets the workspace's agents
	// change files in the folder. Empty is read-only, the default every caller
	// gets unless a person agreed to more (see linked_folder_access.go).
	Access string `json:"access,omitempty"`
	// Look asks for the lead's look at the folder once it is linked: the two
	// doors send it when the preview said a look will start. Honored only for
	// a write link made from a folder chosen in Ori, including one Ori linked
	// read only.
	Look bool `json:"look,omitempty"`
	// SuggestFrom is a Downloads link's id when the folder was picked through
	// Suggest folders… → Choose a folder…. The folder is checked before it is
	// linked (Files' move rules, no overlap with the downloads, the same
	// disk), a folder already linked here is used as it is, and otherwise the
	// link is read only, with no look. It needs the dialog's selection.
	SuggestFrom string `json:"suggest_from,omitempty"`
	// ReuseExisting is for a read link selected during Base setup. It
	// preserves existing grants and never starts a look or a move.
	ReuseExisting bool `json:"reuse_existing,omitempty"`
}

// directoryView is a directory reference with what agents can do there.
type directoryView struct {
	DirectoryReference
	LinkedFolderView
}

func (h *HTTPHandler) viewDirectory(ws *Workspace, ref DirectoryReference) directoryView {
	return directoryView{DirectoryReference: ref, LinkedFolderView: ws.ViewLinkedFolder(ref, h.ownFolder(ws.ID))}
}

// scopedPathSelectionResolver reads back a selection the issuer bound to one
// workspace.
type scopedPathSelectionResolver interface {
	ResolveFor(token, scope string) (string, error)
}

// CreateDirectory handles POST /api/workspaces/:id/directories
func (h *HTTPHandler) CreateDirectory(w http.ResponseWriter, r *http.Request) {
	workspaceID := r.PathValue("workspaceID")

	var req CreateDirectoryRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	if token := strings.TrimSpace(req.SelectionToken); token != "" {
		if req.Path != "" {
			orihttp.BadRequest(w, "Send a folder selection or a path, not both")
			return
		}
		resolver, ok := h.pathSelectionIssuer.(scopedPathSelectionResolver)
		if !ok {
			orihttp.ServiceUnavailable(w, "Trusted folder selection is unavailable")
			return
		}
		selected, err := resolver.ResolveFor(token, workspaceID)
		if err != nil {
			orihttp.BadRequest(w, "That folder selection expired. Paste the path again.")
			return
		}
		req.Path = selected
		if strings.TrimSpace(req.Name) == "" {
			req.Name = filepath.Base(selected)
		}
	}

	if req.Name == "" {
		orihttp.BadRequest(w, "Directory name is required")
		return
	}
	if req.Path == "" {
		orihttp.BadRequest(w, "Directory path is required")
		return
	}

	if req.Access != "" && req.Access != LinkedFolderRead && req.Access != LinkedFolderWrite {
		orihttp.BadRequest(w, "access must be read or write")
		return
	}

	workspace, err := h.store.Get(workspaceID)
	if err != nil {
		orihttp.NotFound(w, fmt.Sprintf("Workspace not found: %v", err))
		return
	}

	if req.ReuseExisting && (strings.TrimSpace(req.SelectionToken) == "" || req.Access == LinkedFolderWrite || req.Look || req.SuggestFrom != "") {
		orihttp.BadRequest(w, "Choose the folder in the folder dialog. Nothing was linked.")
		return
	}

	if req.SuggestFrom != "" {
		if strings.TrimSpace(req.SelectionToken) == "" || req.Access == LinkedFolderWrite || req.Look {
			orihttp.BadRequest(w, "Choose the folder in the folder dialog. Nothing was linked.")
			return
		}
		existing, refusal := h.chooseFolderToLink(workspaceID, req.SuggestFrom, req.Path, req.Name)
		if refusal != "" {
			orihttp.Conflict(w, refusal)
			return
		}
		if existing != nil {
			// Already linked: used as it is, with the access it already has.
			h.reusedFolder(w, workspace, *existing)
			return
		}
	}

	dir := DirectoryReference{
		ID:          uuid.New().String(),
		WorkspaceID: workspaceID,
		Name:        req.Name,
		Path:        req.Path,
		X:           req.X,
		Y:           req.Y,
		CreatedAt:   time.Now(),
		UpdatedAt:   time.Now(),
	}

	note := ""
	fromDoor := false
	if req.Access == LinkedFolderWrite {
		linked, linkedNote, ok := h.linkFolderForWriting(w, r, req, dir)
		if !ok {
			return
		}
		workspace, note = linked, linkedNote
		fromDoor = req.Look
	} else if req.ReuseExisting {
		// Check and add under one lock. Returning the existing link must
		// neither increment the workspace version nor publish a new event.
		reused := errors.New("folder already linked")
		var existing *DirectoryReference
		err := h.store.Update(workspaceID, func(current *Workspace) error {
			workspace = current
			var refusal string
			existing, refusal = existingFolderLink(current.DirectoryReferences, dir.Path, dir.Name)
			if refusal != "" {
				return errors.New(refusal)
			}
			if existing != nil {
				return reused
			}
			return current.AddDirectoryReference(dir)
		})
		if errors.Is(err, reused) {
			h.reusedFolder(w, workspace, *existing)
			return
		}
		if err != nil {
			orihttp.InternalError(w, "Could not confirm the link. Check Files before trying again.")
			return
		}
	} else {
		if err := workspace.AddDirectoryReference(dir); err != nil {
			orihttp.BadRequest(w, fmt.Sprintf("Failed to add directory: %v", err))
			return
		}

		if err := h.store.Save(workspace); err != nil {
			orihttp.InternalError(w, fmt.Sprintf("Failed to save workspace: %v", err))
			return
		}
	}

	createdDir, err := workspace.GetDirectoryReference(dir.ID)
	if err != nil {
		logger.Debug("Could not retrieve created directory, using original", logger.Fields{"directory_id": dir.ID, "error": err})
		createdDir = &dir
	}
	// The link is saved; the lead's look at it starts now (link-folder-look).
	// A look that cannot start never fails or undoes the link.
	looking := fromDoor && h.linkedFolderLooks != nil && createdDir.ID == dir.ID &&
		h.linkedFolderLooks.Linked(r.Context(), workspace, *createdDir)

	if h.eventBus != nil {
		h.eventBus.Publish(Event{
			Type:        EventWorkspaceUpdated,
			WorkspaceID: workspaceID,
			Source:      "api",
			Data: map[string]any{
				"action":    "directory_created",
				"directory": createdDir,
			},
		})
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	if encErr := json.NewEncoder(w).Encode(map[string]any{
		"message":   "Directory reference created successfully",
		"directory": h.viewDirectory(workspace, *createdDir),
		"note":      note,
		"look":      looking,
		"workspace": workspaceID,
	}); encErr != nil {
		logger.Error("Failed to encode response", logger.Fields{"error": encErr})
	}
}

func (h *HTTPHandler) reusedFolder(w http.ResponseWriter, ws *Workspace, ref DirectoryReference) {
	writeJSON(w, http.StatusOK, map[string]any{
		"message":   "That folder is already linked.",
		"directory": h.viewDirectory(ws, ref),
		"reused":    true,
		"workspace": ws.ID,
	})
}

// ListDirectories handles GET /api/workspaces/:id/directories
func (h *HTTPHandler) ListDirectories(w http.ResponseWriter, r *http.Request) {
	workspaceID := r.PathValue("workspaceID")

	workspace, err := h.store.Get(workspaceID)
	if err != nil {
		orihttp.NotFound(w, fmt.Sprintf("Workspace not found: %v", err))
		return
	}

	directories := make([]directoryView, 0, len(workspace.DirectoryReferences))
	for _, directory := range workspace.DirectoryReferences {
		if directory.Purpose != "sample_library" {
			directories = append(directories, h.viewDirectory(workspace, directory))
		}
	}
	preview := workspace.PreviewLinkedFolder()
	preview.Look = h.willLookLinked(r, workspace)
	w.Header().Set("Content-Type", "application/json")
	if encErr := json.NewEncoder(w).Encode(map[string]any{
		"directories": directories,
		"count":       len(directories),
		"link_access": preview,
		"workspace":   workspaceID,
	}); encErr != nil {
		logger.Error("Failed to encode response", logger.Fields{"error": encErr})
	}
}

// GetDirectory handles GET /api/workspaces/:id/directories/:dir_id
func (h *HTTPHandler) GetDirectory(w http.ResponseWriter, r *http.Request) {
	workspaceID := r.PathValue("workspaceID")
	dirID := r.PathValue("dirId")

	workspace, err := h.store.Get(workspaceID)
	if err != nil {
		orihttp.NotFound(w, fmt.Sprintf("Workspace not found: %v", err))
		return
	}

	dir, err := workspace.GetDirectoryReference(dirID)
	if err != nil || dir.Purpose == "sample_library" {
		orihttp.NotFound(w, "Directory reference not found")
		return
	}

	w.Header().Set("Content-Type", "application/json")
	if encErr := json.NewEncoder(w).Encode(map[string]any{
		"directory": h.viewDirectory(workspace, *dir),
		"workspace": workspaceID,
	}); encErr != nil {
		logger.Error("Failed to encode response", logger.Fields{"error": encErr})
	}
}

// UpdateDirectory handles PUT /api/workspaces/:id/directories/:dir_id
func (h *HTTPHandler) UpdateDirectory(w http.ResponseWriter, r *http.Request) {
	workspaceID := r.PathValue("workspaceID")
	dirID := r.PathValue("dirId")

	var req struct {
		Name *string  `json:"name,omitempty"`
		Path *string  `json:"path,omitempty"`
		X    *float64 `json:"x,omitempty"`
		Y    *float64 `json:"y,omitempty"`
	}

	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	// Allocate a lock only for a real link. Re-read it under the lock to
	// serialize relinks with the final Files destination check and rename.
	existing, err := h.store.Get(workspaceID)
	if err != nil {
		orihttp.NotFound(w, fmt.Sprintf("Workspace not found: %v", err))
		return
	}
	if _, err := existing.GetDirectoryReference(dirID); err != nil {
		orihttp.NotFound(w, err.Error())
		return
	}
	unlock := lockLinkedMoveKey(workspaceID, dirID)
	defer unlock()
	workspace, err := h.store.Get(workspaceID)
	if err != nil {
		orihttp.NotFound(w, fmt.Sprintf("Workspace not found: %v", err))
		return
	}

	dir, err := workspace.GetDirectoryReference(dirID)
	if err != nil {
		orihttp.NotFound(w, err.Error())
		return
	}

	if req.Path != nil && dirID == workspace.AnchorDirectoryReferenceID() && *req.Path != dir.Path {
		orihttp.Conflict(w, "Use the workspace anchor relink action so folder ownership and access are checked together")
		return
	}

	// Apply updates
	if req.Name != nil {
		dir.Name = *req.Name
	}
	if req.Path != nil {
		dir.Path = *req.Path
	}
	if req.X != nil {
		dir.X = *req.X
	}
	if req.Y != nil {
		dir.Y = *req.Y
	}

	note := ""
	if req.Path != nil && workspace.hasLinkedFolderGrant(dirID) {
		moved, movedNote, ok := h.relinkWritableFolder(w, r, workspaceID, *dir)
		if !ok {
			return
		}
		workspace, note = moved, movedNote
	} else {
		if err := workspace.UpdateDirectoryReference(*dir); err != nil {
			orihttp.BadRequest(w, fmt.Sprintf("Failed to update directory: %v", err))
			return
		}

		if err := h.store.Save(workspace); err != nil {
			orihttp.InternalError(w, fmt.Sprintf("Failed to save workspace: %v", err))
			return
		}
	}

	updatedDir, err := workspace.GetDirectoryReference(dirID)
	if err != nil {
		logger.Debug("Could not retrieve updated directory, using original", logger.Fields{"directory_id": dirID, "error": err})
		updatedDir = dir
	}

	if h.eventBus != nil {
		h.eventBus.Publish(Event{
			Type:        EventWorkspaceUpdated,
			WorkspaceID: workspaceID,
			Source:      "api",
			Data: map[string]any{
				"action":    "directory_updated",
				"directory": updatedDir,
			},
		})
	}

	w.Header().Set("Content-Type", "application/json")
	if encErr := json.NewEncoder(w).Encode(map[string]any{
		"message":   "Directory reference updated successfully",
		"directory": h.viewDirectory(workspace, *updatedDir),
		"note":      note,
		"workspace": workspaceID,
	}); encErr != nil {
		logger.Error("Failed to encode response", logger.Fields{"error": encErr})
	}
}

// DeleteDirectory handles DELETE /api/workspaces/:id/directories/:dir_id
func (h *HTTPHandler) DeleteDirectory(w http.ResponseWriter, r *http.Request) {
	workspaceID := r.PathValue("workspaceID")
	dirID := r.PathValue("dirId")

	workspace, err := h.store.Get(workspaceID)
	if err != nil {
		orihttp.NotFound(w, fmt.Sprintf("Workspace not found: %v", err))
		return
	}

	unlinked := ""
	if dir, err := workspace.GetDirectoryReference(dirID); err == nil {
		unlinked = linkLabel(*dir)
	}
	if err := workspace.DeleteDirectoryReference(dirID); err != nil {
		orihttp.NotFound(w, err.Error())
		return
	}

	unlock := lockLinkedMoveKey(workspaceID, dirID)
	defer unlock()
	// The link and the access it gave are removed in one update, against the
	// record as it is now; then the running connection is brought in line.
	var before, after *Workspace
	if err := h.store.Update(workspaceID, func(current *Workspace) error {
		before = &Workspace{ID: current.ID, MCPBindings: current.GetMCPBindings()}
		after = current
		return current.DeleteDirectoryReference(dirID)
	}); err != nil {
		orihttp.InternalError(w, fmt.Sprintf("Failed to save workspace: %v", err))
		return
	}
	h.refreshFilesystemConnections(before, after)
	// Unlinking ends the lead's look at the folder and removes its report.
	if h.linkedFolderLooks != nil {
		h.linkedFolderLooks.Unlinked(workspaceID, dirID)
	}
	// Unlinking drops the folder's last move: its Undo goes with the link. A
	// move that filed into it from another link keeps its record, and its
	// Undo line says why it can no longer be undone (LinkedMoveStore.Lines).
	if err := h.linkedMoves.Forget(workspaceID, dirID); err != nil {
		logger.Warn("Could not forget the unlinked folder's last move", logger.Fields{"workspace_id": workspaceID, "error": err.Error()})
	}
	// A proposal open for the folder ends: nothing it suggested can move now.
	h.endProposalsFor(workspaceID, dirID, unlinked)

	if h.eventBus != nil {
		h.eventBus.Publish(Event{
			Type:        EventWorkspaceUpdated,
			WorkspaceID: workspaceID,
			Source:      "api",
			Data: map[string]any{
				"action":       "directory_deleted",
				"directory_id": dirID,
			},
		})
	}

	w.Header().Set("Content-Type", "application/json")
	if encErr := json.NewEncoder(w).Encode(map[string]any{
		"message":      "Directory reference deleted successfully",
		"directory_id": dirID,
		"workspace":    workspaceID,
	}); encErr != nil {
		logger.Error("Failed to encode response", logger.Fields{"error": encErr})
	}
}

// ListDirectoryFiles handles GET /api/workspaces/:id/directories/:dir_id/files
func (h *HTTPHandler) ListDirectoryFiles(w http.ResponseWriter, r *http.Request) {
	workspaceID := r.PathValue("workspaceID")
	dirID := r.PathValue("dirId")

	workspace, err := h.store.Get(workspaceID)
	if err != nil {
		orihttp.NotFound(w, fmt.Sprintf("Workspace not found: %v", err))
		return
	}

	files, err := workspace.ListDirectoryFiles(dirID)
	if err != nil {
		orihttp.BadRequest(w, fmt.Sprintf("Failed to list files: %v", err))
		return
	}

	// Surface nested registered workspaces in this linked folder as openable
	// references (workspace-aware linked folders).
	if dir, dErr := workspace.GetDirectoryReference(dirID); dErr == nil {
		annotateWorkspaceEntries(h.store, dir.Path, files)
	}

	w.Header().Set("Content-Type", "application/json")
	if encErr := json.NewEncoder(w).Encode(map[string]any{
		"files":        files,
		"count":        len(files),
		"directory_id": dirID,
		"workspace":    workspaceID,
	}); encErr != nil {
		logger.Error("Failed to encode response", logger.Fields{"error": encErr})
	}
}

// ReadDirectoryFile handles GET /api/workspaces/:id/directories/:dir_id/files/*
// The file path is everything after /files/
func (h *HTTPHandler) ReadDirectoryFile(w http.ResponseWriter, r *http.Request) {
	workspaceID := r.PathValue("workspaceID")
	dirID := r.PathValue("dirId")
	filePath := r.PathValue("filePath")

	if filePath == "" {
		orihttp.BadRequest(w, "File path is required")
		return
	}

	workspace, err := h.store.Get(workspaceID)
	if err != nil {
		orihttp.NotFound(w, fmt.Sprintf("Workspace not found: %v", err))
		return
	}

	content, err := workspace.ReadDirectoryFile(dirID, filePath)
	if err != nil {
		if strings.Contains(err.Error(), "not found") {
			orihttp.NotFound(w, err.Error())
		} else if strings.Contains(err.Error(), "access denied") || strings.Contains(err.Error(), "not allowed") {
			orihttp.Forbidden(w, err.Error())
		} else {
			orihttp.BadRequest(w, fmt.Sprintf("Failed to read file: %v", err))
		}
		return
	}

	// Determine content type based on file extension
	contentType := "application/octet-stream"
	lowerPath := strings.ToLower(filePath)
	switch {
	case strings.HasSuffix(lowerPath, ".json"):
		contentType = "application/json"
	case strings.HasSuffix(lowerPath, ".txt"):
		contentType = "text/plain"
	case strings.HasSuffix(lowerPath, ".md"):
		contentType = "text/markdown"
	case strings.HasSuffix(lowerPath, ".html"), strings.HasSuffix(lowerPath, ".htm"):
		contentType = "text/html"
	case strings.HasSuffix(lowerPath, ".css"):
		contentType = "text/css"
	case strings.HasSuffix(lowerPath, ".js"):
		contentType = "application/javascript"
	case strings.HasSuffix(lowerPath, ".go"):
		contentType = "text/x-go"
	case strings.HasSuffix(lowerPath, ".py"):
		contentType = "text/x-python"
	case strings.HasSuffix(lowerPath, ".yaml"), strings.HasSuffix(lowerPath, ".yml"):
		contentType = "text/yaml"
	case strings.HasSuffix(lowerPath, ".xml"):
		contentType = "application/xml"
	case strings.HasSuffix(lowerPath, ".csv"):
		contentType = "text/csv"
	}

	w.Header().Set("Content-Type", contentType)
	// A linked HTML document is user data, never an Ori page authorized
	// to call same-origin workspace APIs when opened in a browser tab.
	w.Header().Set("Content-Security-Policy", workspaceOutputPolicy)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-File-Path", filePath)
	w.Header().Set("X-Directory-ID", dirID)
	if _, writeErr := w.Write(content); writeErr != nil {
		logger.Error("Failed to write response", logger.Fields{"error": writeErr})
	}
}
