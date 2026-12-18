package sessionhttp

import (
	"context"

	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

// WorkspaceBuildPreparationObservation is a read-only projection, not an accepted
// request or permission to resume. Callers supply an owner-scoped stored build.
type WorkspaceBuildPreparationObservation struct {
	State                string   `json:"state"`
	Message              string   `json:"message,omitempty"`
	WorkspaceID          string   `json:"workspace_id,omitempty"`
	FolderSlug           string   `json:"folder_slug,omitempty"`
	Name                 string   `json:"name,omitempty"`
	Members              []string `json:"members,omitempty"`
	FolderName           string   `json:"folder_name,omitempty"`
	SourceReceiptPending bool     `json:"source_receipt_pending,omitempty"`
}

// Recording a verified source receipt is projection bookkeeping, not a setup
// continuation. Keep it outside the pure observer and outside build-store locks.
func (h *Handler) recordObservedBuildPreparation(ctx context.Context, owner string, build personalassistant.WorkspaceBuildSession, view *WorkspaceBuildPreparationObservation) {
	if build.PlacementSource == nil || (view.State != "prepared" && view.State != "hired") {
		return
	}
	recorder, ok := h.workspaceBuild.Placement.(interface {
		RecordPreparedOutcome(context.Context, string, personalassistant.WorkspaceBuildSession, WorkspaceBuildPreparationObservation) error
	})
	view.SourceReceiptPending = !ok
	if ok {
		view.SourceReceiptPending = recorder.RecordPreparedOutcome(ctx, owner, build, *view) != nil
	}
}
