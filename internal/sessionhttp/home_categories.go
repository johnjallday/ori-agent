package sessionhttp

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/folderpath"
	"github.com/johnjallday/ori-agent/internal/homecategories"
)

type categoryBoundary struct {
	home   string
	own    []string
	guards folderpath.RootGuards
}

func (h *Handler) categoryBoundary() (categoryBoundary, error) {
	if h.folderManager == nil || h.workspaceStore == nil {
		return categoryBoundary{}, errors.New("folder locations unavailable")
	}
	home, err := h.folderManager.EverydayHome()
	if err != nil || !filepath.IsAbs(home) || filepath.Dir(home) == home {
		return categoryBoundary{}, errors.New("home unavailable")
	}
	guards := h.everydayGuards()
	guards.HomeDir = home
	return categoryBoundary{home, h.everydayOwnFolders(), guards}, nil
}

func (b categoryBoundary) safe(path string) bool {
	if !filepath.IsAbs(path) || folderpath.RejectUnsafeRoot(path, b.guards) != nil || folderpath.IsAncestor(path, b.home) {
		return false
	}
	for _, protected := range b.own {
		clean := folderpath.CleanGuard(protected)
		if clean != "" && clean != b.home && folderpath.RootsOverlap(clean, path) {
			return false
		}
	}
	return true
}

func standardCategoryRoot(key string) bool {
	return key == "music" || slices.Contains(everydayKeys[:], key)
}

type homeChoice struct {
	homecategories.HomeLocation
	path, identity string
}

func (b categoryBoundary) choices(ctx context.Context, scope string) ([]homeChoice, error) {
	places, err := folderdigest.HomeFolderChoices(ctx, b.home, b.own)
	if err != nil {
		return nil, err
	}
	var choices []homeChoice
	for _, p := range places {
		if p.Identity == "" || standardCategoryRoot(strings.ToLower(p.Name)) || !b.safe(p.Path) {
			continue
		}
		key := fmt.Sprintf("home:%x", sha256.Sum256([]byte(scope+"\x00"+p.Path+"\x00"+p.Identity)))
		choices = append(choices, homeChoice{homecategories.HomeLocation{Key: key, Name: p.Name}, p.Path, p.Identity})
	}
	return choices, nil
}

// HomeFolderList is local to the chooser. The path describes the directory
// we listed and is never a selectable root or part of a saved review.
type HomeFolderList struct {
	HomePath  string                        `json:"home_path"`
	Locations []homecategories.HomeLocation `json:"locations"`
}

func (h *Handler) CategoryLocations(ctx context.Context, scope string) (HomeFolderList, error) {
	b, err := h.categoryBoundary()
	if err != nil {
		return HomeFolderList{}, err
	}
	choices, err := b.choices(ctx, scope)
	if err != nil {
		return HomeFolderList{}, err
	}
	out := HomeFolderList{HomePath: b.home, Locations: make([]homecategories.HomeLocation, 0, len(choices))}
	for _, choice := range choices {
		out.Locations = append(out.Locations, choice.HomeLocation)
	}
	return out, nil
}

var ErrCategoryLocationChanged = errors.New("home folder selection changed")

// ScanCategories accepts only location keys. Resolve Home picks against the
// current listing, never a browser-supplied path or a replacement folder.
func (h *Handler) ScanCategories(ctx context.Context, scope string, keys []string) (homecategories.Review, error) {
	return h.scanCategories(ctx, scope, keys, false)
}

// DiscoverCategoryNames uses the same location and identity checks as a
// local scan, without reading below the names the person can review.
func (h *Handler) DiscoverCategoryNames(ctx context.Context, scope string, keys []string) (homecategories.Review, error) {
	return h.scanCategories(ctx, scope, keys, true)
}

func (h *Handler) scanCategories(ctx context.Context, scope string, keys []string, namesOnly bool) (homecategories.Review, error) {
	var empty homecategories.Review
	if len(keys) == 0 {
		return empty, errors.New("invalid selection")
	}
	b, err := h.categoryBoundary()
	if err != nil {
		return empty, err
	}
	seen := map[string]bool{}
	var available map[string]homeChoice
	var picked []homecategories.HomeLocation
	opts := folderdigest.SurveyOptions{SelectedOnly: true, NamesOnly: namesOnly, Skip: b.own, Expected: map[string]string{}}
	for _, key := range keys {
		if seen[key] {
			return empty, errors.New("duplicate location")
		}
		seen[key] = true
		var path string
		switch {
		case standardCategoryRoot(key):
			path, err = h.folderManager.EverydayRoot(key)
			if err != nil || !b.safe(path) {
				path = ""
			}
		case strings.HasPrefix(key, "home:") && len(key) == len("home:")+64:
			if available == nil {
				choices, err := b.choices(ctx, scope)
				if err != nil {
					return empty, err
				}
				available = make(map[string]homeChoice, len(choices))
				for _, choice := range choices {
					available[choice.Key] = choice
				}
			}
			choice, ok := available[key]
			if !ok {
				return empty, ErrCategoryLocationChanged
			}
			path = choice.path
			opts.Expected[path] = choice.identity
			picked = append(picked, choice.HomeLocation)
		default:
			return empty, errors.New("unknown location")
		}
		opts.Roots = append(opts.Roots, folderdigest.SurveyRoot{Key: key, Path: path})
	}
	survey, err := folderdigest.SurveyHome(ctx, b.home, opts)
	if err != nil {
		return empty, err
	}
	review := homecategories.FromSurvey(scope, keys, survey)
	review.HomeLocations = picked
	return review, nil
}

// CategoryLookBoundary is rebuilt on every request, including replay. Only
// eligible directories below this Home are available to the local chooser.
func (h *Handler) CategoryLookBoundary(scope string) (homecategories.Boundary, error) {
	b, err := h.categoryBoundary()
	if err != nil {
		return homecategories.Boundary{}, err
	}
	out := homecategories.Boundary{Scope: scope, Home: folderpath.CleanGuard(b.home)}
	for _, path := range append(b.own, folderdigest.ApplicationDirectories(out.Home)...) {
		out.Protected = append(out.Protected, folderpath.CleanGuard(path))
	}
	return out, nil
}
