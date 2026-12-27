package sessionhttp

import (
	"context"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Only the empty Base creator stamps a group. The marker survives a rename
// but does not carry over to a copy, another owner, or a provider Home.
const interestBaseKey = "interest_base_v1"

func interestBaseIdentity(id, owner string) string {
	return id + ":" + owner
}

func isInterestBase(ws *workspace.Workspace, owner string) bool {
	if ws == nil || ws.ID == "" || owner == "" || ws.OwnerUserID != owner ||
		ws.Status != workspace.StatusActive || !hasDeferredGroupManager(ws) {
		return false
	}
	if _, removed := ws.GetSharedData(workspace.RemovedAssistantProgramStateKey); removed {
		return false
	}
	marker, _ := ws.GetSharedData(interestBaseKey)
	return marker == interestBaseIdentity(ws.ID, owner)
}

// OwnsInterestBase identifies a general Base for its owner’s manual visit.
func (h *Handler) OwnsInterestBase(ctx context.Context, ws *workspace.Workspace) bool {
	if ws == nil || ws.Kind != "group" || h.currentUserID == nil {
		return false
	}
	owner, err := h.currentUserID(ctx)
	return err == nil && isInterestBase(ws, owner)
}
