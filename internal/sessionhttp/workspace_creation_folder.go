package sessionhttp

import (
	"errors"
	"net/http"
	"path/filepath"

	"github.com/johnjallday/ori-agent/internal/pathselection"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func (h *Handler) creationFolder(token, opID string) (string, error) {
	resolver, ok := h.pathSelections.(interface {
		ResolveForCreation(string, string) (string, error)
	})
	if !ok {
		return "", pathselection.ErrUnavailable
	}
	return resolver.ResolveForCreation(token, opID)
}

func (h *Handler) checkCreationFolder(w http.ResponseWriter, token, opID string) bool {
	if _, err := h.creationFolder(token, opID); err != nil {
		creationOperationError(w, http.StatusConflict, "folder_selection_unavailable", "That folder selection expired or changed. Choose the folder again.")
		return false
	}
	return true
}

// The winning create writes only a plain directory reference. Observation
// reads the saved outcome; it never re-enters this code. A failed link is not
// a failed workspace creation and must not roll back the new workspace.
func (h *Handler) finishCreationFolder(op *workspaceCreationOperation, token string) string {
	if op == nil || !op.claimed || h.workspaceTaskStore == nil {
		return "not_linked"
	}
	outcome := "unconfirmed"
	err := h.workspaceTaskStore.Update(op.WorkspaceID, func(ws *workspace.Workspace) error {
		if ws.ID != op.WorkspaceID || ws.OwnerUserID != op.Owner || ws.SharedData[creationOperationIDKey] != op.ID || ws.SharedData[creationOperationDigestKey] != op.Digest || !manualWorkspace(ws) {
			return errors.New("new workspace identity changed")
		}
		path, err := h.creationFolder(token, op.ID)
		if err != nil {
			outcome = "not_linked"
			return err
		}
		return ws.AddDirectoryReference(workspace.DirectoryReference{Name: filepath.Base(path), Path: path})
	})
	if err != nil {
		return outcome
	}
	return "linked"
}
