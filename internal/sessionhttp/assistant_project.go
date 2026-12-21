package sessionhttp

import (
	"context"

	"github.com/johnjallday/ori-agent/internal/session"
)

// ReviewProject uses Blank's own manager declaration and effective model. A
// collision needs a different workspace name, not reuse or an invisible suffix.
func (h *Handler) ReviewProject(ctx context.Context, offer *session.ProjectOffer) error {
	plan, err := h.ReviewFolderManager(offer.Name)
	if err != nil {
		return err
	}
	role := plan.Roles[0]
	if role.Action != "create" || role.Name != workspaceManagerBaseName(offer.Name) || h.workspaceNameTaken(ctx, offer.Name) {
		return session.ErrProjectChanged
	}
	offer.Manager, offer.Provider, offer.Model = role.Name, role.Provider, role.Model
	offer.PlanRevision, offer.ConfigDigest = plan.PlanRevision, role.ConfigDigest
	return nil
}
