package server

import (
	"errors"
	"net/http"
)

// Resolve only the chooser that supplied this New Workspace draft. Do not use
// a linked path from the new workspace, reuse an agent Start, or grant search.
func (b *ServerBuilder) creatorCopySource(r *http.Request, workspaceID, source, selection string) (string, error) {
	unavailable := errors.New("the folder selection is no longer available")
	if b.userProvider == nil || b.workspaceFileStore == nil {
		return "", unavailable
	}
	owner, err := b.userProvider.CurrentUserID(r.Context())
	if err != nil || owner == "" {
		return "", unavailable
	}
	ws, err := b.workspaceFileStore.Get(workspaceID)
	if err != nil || ws.OwnerUserID != owner {
		return "", unavailable
	}
	switch source {
	case "search":
		if b.server != nil && b.server.fileSearch != nil {
			if local, ok := b.server.chatFolderOwner(r); ok && local == owner {
				if err := b.server.fileSearch.CanCreate(r.Context(), owner, selection); err != nil {
					return "", err
				}
				return b.server.fileSearch.ReviewedRoot(r.Context(), owner, selection)
			}
		}
	case "agent":
		if b.folderAgentService != nil {
			return b.folderAgentService.WorkspaceCopySource(owner, selection)
		}
	}
	return "", unavailable
}
