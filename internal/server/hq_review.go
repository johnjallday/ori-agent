package server

import (
	"context"
	"fmt"

	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// ReadFilingReview checks the saved installation, binding and root generation
// without touching the managed folder. Never call Status or Scan on HQ entry.
func (b *ServerBuilder) folderReviews(ctx context.Context, user string, ws *workspace.Workspace, cleanup bool) ([]personalassistant.Decision, bool) {
	var rows []personalassistant.Decision
	partial := false
	if ws.HasInstalledCapability(workspace.CapabilityFileJanitor) && b.fileJanitorService == nil {
		partial = true
	} else if ws.HasInstalledCapability(workspace.CapabilityFileJanitor) {
		review, err := b.fileJanitorService.ReadFilingReview(ctx, user, ws.ID)
		if err != nil || review.Revoked {
			partial = true
		} else if review.State == "ready" && review.ReviewCounts != nil && review.Pending > 0 {
			label := "files"
			if review.Pending == 1 {
				label = "file"
			}
			rows = append(rows, personalassistant.Decision{Kind: "filing", ID: review.BatchID, Title: fmt.Sprintf("Review %d %s for filing", review.Pending, label), Reason: "Filing", Revision: review.RootID})
		}
	}
	if cleanup && b.folderAgentService != nil {
		for _, ref := range ws.DirectoryReferences {
			if ref.WorkspaceID == ws.ID && ref.Purpose == "" && b.folderAgentService.IsDesktop(ref.Path) {
				rows = append(rows, personalassistant.Decision{Kind: "desktop", ID: ref.ID, Title: "Screenshots older than 7 days", Reason: "Desktop"})
				break
			}
		}
	}
	return rows, partial
}
