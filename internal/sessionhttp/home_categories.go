package sessionhttp

import (
	"context"
	"errors"
	"path/filepath"
	"slices"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/folderpath"
	"github.com/johnjallday/ori-agent/internal/homecategories"
)

// ScanCategories accepts only location keys. Resolve only after explicit
// selection, so opening the chooser never prompts for folder access.
func (h *Handler) ScanCategories(ctx context.Context, scope string, keys []string) (homecategories.Review, error) {
	var empty homecategories.Review
	if h.folderManager == nil || h.workspaceStore == nil || len(keys) == 0 || len(keys) > 4 {
		return empty, errors.New("invalid selection")
	}
	home, err := h.folderManager.EverydayHome()
	if err != nil {
		return empty, err
	}
	own := h.everydayOwnFolders()
	guards := h.everydayGuards()
	guards.HomeDir = home
	var roots []folderdigest.SurveyRoot
	for i, key := range keys {
		if (key != "music" && !slices.Contains(everydayKeys[:], key)) || slices.Contains(keys[:i], key) {
			return empty, errors.New("unknown location")
		}
		path, err := h.folderManager.EverydayRoot(key)
		if err != nil || !filepath.IsAbs(path) || folderpath.RejectUnsafeRoot(path, guards) != nil || folderpath.IsAncestor(path, home) {
			path = ""
		}
		for _, protected := range own {
			clean := folderpath.CleanGuard(protected)
			if clean != "" && clean != home && folderpath.IsAncestor(clean, path) {
				path = ""
			}
		}
		roots = append(roots, folderdigest.SurveyRoot{Key: key, Path: path})
	}
	survey, err := folderdigest.SurveyHome(ctx, home, folderdigest.SurveyOptions{SelectedOnly: true, Roots: roots, Skip: own})
	if err != nil {
		return empty, err
	}
	return homecategories.FromSurvey(scope, keys, survey), nil
}
