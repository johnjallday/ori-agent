package server

import (
	"context"

	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Desktop cleanup is independent of any saved capability review.
func (b *ServerBuilder) folderReviews(ctx context.Context, _ string, ws *workspace.Workspace, cleanup bool) ([]personalassistant.Decision, bool) {
	if cleanup && b.folderAgentService != nil {
		for _, ref := range ws.DirectoryReferences {
			if ref.WorkspaceID == ws.ID && ref.Purpose == "" && b.folderAgentService.IsDesktop(ref.Path) {
				title := "Older screenshots"
				if wait := b.workspaceHandler.DesktopWait(ctx, ws.ID, ref.ID); wait != "" {
					title = "Screenshots older than " + wait
				}
				return []personalassistant.Decision{{Kind: "desktop", ID: ref.ID, Title: title, Reason: "Desktop"}}, false
			}
		}
	}
	return nil, false
}
