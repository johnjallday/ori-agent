package sessionhttp

import (
	"errors"
	"path/filepath"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/folderpath"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// ReviewFolderManager uses the same host declaration and naming rules as the
// ordinary Blank creator. No catalog entry, installed capability or LLM needed.
func (h *Handler) ReviewFolderManager(name string) (ReviewedTemplateCreationPlan, error) {
	if h == nil || h.agentStore == nil {
		return ReviewedTemplateCreationPlan{}, ErrReviewedPlanUnsupported
	}
	return h.reviewSingleRole(h.blankWorkspaceTemplate(name))
}

func (h *Handler) ReviewInboxRoot(path string) (*workspace.Workspace, error) {
	if h.workspaceStore == nil || !filepath.IsAbs(path) {
		return nil, projectconnection.ErrUnavailable
	}
	guards := folderpath.DefaultRootGuards()
	guards.ExtraForbidden = []string{h.workspaceStore.BasePath(), h.createWorkspaceLocation("")}
	root, err := folderpath.ValidateRoot(path, guards)
	if err != nil {
		return nil, err
	}
	if root != path || directoryid.At(root) == "" {
		return nil, projectconnection.ErrFolderUnavailable
	}
	if err := folderpath.CheckReadable(root); err != nil {
		return nil, err
	}
	primary, ok := h.anchorStore().(projectconnection.FolderOwnerStore)
	if !ok {
		return nil, projectconnection.ErrUnavailable
	}
	for _, source := range []projectconnection.FolderOwnerStore{primary, h.workspaceStore} {
		if owner, err := projectconnection.UniqueFolderOwner(source, root, ""); err != nil || owner != "" {
			return nil, errors.New("folder ownership could not be confirmed")
		}
	}
	return nil, nil
}
