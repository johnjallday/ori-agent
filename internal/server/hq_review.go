package server

import (
	"context"

	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Desktop cleanup is independent of any saved capability review.
func (b *ServerBuilder) folderReviews(_ context.Context, _ string, ws *workspace.Workspace, cleanup bool) ([]personalassistant.Decision, bool) {
	if cleanup && b.folderAgentService != nil {
		for _, ref := range ws.DirectoryReferences {
			if ref.WorkspaceID == ws.ID && ref.Purpose == "" && b.folderAgentService.IsDesktop(ref.Path) {
				return []personalassistant.Decision{{Kind: "desktop", ID: ref.ID, Title: "Screenshots older than 7 days", Reason: "Desktop"}}, false
			}
		}
	}
	return nil, false
}
