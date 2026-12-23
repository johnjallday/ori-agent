package filesearch

import (
	"context"
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/knownfolder"
)

// AwayRoot is a comparison witness, not a grant. Only the independently
// confirmed Away worker may list it. Never load a Library snapshot here.
type AwayRoot struct {
	Path, Witness string
	Exclude       []string
	Label         string   `json:",omitempty"` // chosen folders only; never part of a managed proof
	LibraryEpochs []string `json:",omitempty"`
}

// Overlaps also catches another spelling of the same APFS directory.
func (a AwayRoot) Overlaps(b AwayRoot) bool {
	return a.Witness == b.Witness || overlap(a.Path, b.Path)
}

// AllowsFolder narrows a remembered relative destination to this review.
// The caller still verifies the live directory under its linked root.
func (a AwayRoot) AllowsFolder(path string) bool {
	return validExclusions([]string{path}) && !excludedPath(path, a.Exclude)
}

func (s *Service) AwayRoot(ctx context.Context, owner, key string, otherRoots []string) (AwayRoot, error) {
	g := s.Policy()
	root, err := knownfolder.ResolveForAnchor(g.Home, key)
	if err != nil || !g.allows(root) {
		return AwayRoot{}, ErrRoot
	}
	return s.reviewRoot(ctx, owner, root, otherRoots, false)
}

// ChosenRoot is a picker witness, not a search source. Apply denials before
// opening the selection; never list a parent to determine its eligibility.
func (s *Service) ChosenRoot(ctx context.Context, owner, path string, boundaries []string) (AwayRoot, error) {
	policy := s.Policy()
	if owner == "" || !policy.allows(path) {
		return AwayRoot{}, ErrRoot
	}
	home, err := physicalGuard(policy.Home)
	if err != nil {
		return AwayRoot{}, ErrRoot
	}
	// A registered read-only workspace link may itself be a symlink.
	// Deny both its spelling and its physical target, including ancestors.
	guards := slices.Clone(boundaries)
	for _, boundary := range boundaries {
		physical, err := physicalGuard(boundary)
		if err != nil {
			return AwayRoot{}, ErrUnavailable
		}
		if physical != boundary {
			guards = append(guards, physical)
		}
	}
	root, err := s.reviewRoot(ctx, owner, path, guards, true)
	if err != nil {
		return AwayRoot{}, err
	}
	if !eligibleSelection(path, home, root.Witness) {
		return AwayRoot{}, ErrRoot
	}
	root.Label = path
	if strings.HasPrefix(path, home+"/") {
		root.Label = "~" + strings.TrimPrefix(path, home)
	}
	return root, nil
}

func (s *Service) reviewRoot(ctx context.Context, owner, root string, otherRoots []string, chosen bool) (AwayRoot, error) {
	a := AwayRoot{Path: root}
	// Nested workspaces and Library exclusions can only narrow the scope.
	// In particular, removing an exclusion invalidates the confirmed scope.
	for _, path := range otherRoots {
		if !filepath.IsAbs(path) {
			return AwayRoot{}, ErrUnavailable
		}
		path = filepath.Clean(path)
		if inside(root, path) {
			return AwayRoot{}, ErrOverlap
		}
		if inside(path, root) {
			rel, err := filepath.Rel(root, path)
			if err != nil || !filepath.IsLocal(rel) {
				return AwayRoot{}, ErrOverlap
			}
			a.Exclude = append(a.Exclude, rel)
		}
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT f.root,l.exclusions,l.epoch FROM filename_sources f JOIN library_sources l ON f.id=l.source WHERE f.owner=? ORDER BY f.id`, owner)
	if err != nil {
		return AwayRoot{}, ErrUnavailable
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var base, raw, epoch string
		var paths []string
		if rows.Scan(&base, &raw, &epoch) != nil || json.Unmarshal([]byte(raw), &paths) != nil || !validExclusions(paths) {
			return AwayRoot{}, ErrUnavailable
		}
		if chosen && overlap(root, base) {
			// Library rotates its consent epoch even when exclusions are
			// restored to the exact spelling observed by an earlier preview.
			a.LibraryEpochs = append(a.LibraryEpochs, epoch)
		}
		for _, p := range paths {
			path := filepath.Join(base, p)
			if inside(root, path) {
				return AwayRoot{}, ErrOverlap
			}
			if inside(path, root) {
				rel, err := filepath.Rel(root, path)
				if err != nil || !filepath.IsLocal(rel) {
					return AwayRoot{}, ErrOverlap
				}
				a.Exclude = append(a.Exclude, rel)
			}
		}
	}
	if rows.Err() != nil {
		return AwayRoot{}, ErrUnavailable
	}
	a.Witness, err = rootWitness(root)
	if err != nil {
		return AwayRoot{}, err
	}
	slices.Sort(a.Exclude)
	a.Exclude = slices.Compact(a.Exclude)
	return a, nil
}
