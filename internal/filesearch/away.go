package filesearch

import (
	"context"
	"encoding/json"
	"path/filepath"
	"slices"

	"github.com/johnjallday/ori-agent/internal/knownfolder"
)

// AwayRoot is a comparison witness, not a grant. Only the independently
// confirmed Away worker may list it. Never load a Library snapshot here.
type AwayRoot struct {
	Path, Witness string
	Exclude       []string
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
	w, err := rootWitness(root)
	if err != nil {
		return AwayRoot{}, err
	}
	a := AwayRoot{Path: root, Witness: w}
	// Nested workspaces and Library exclusions can only narrow the scope.
	// In particular, removing an exclusion invalidates the confirmed scope.
	for _, path := range otherRoots {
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
	rows, err := s.DB.QueryContext(ctx, `SELECT f.root,l.exclusions FROM filename_sources f JOIN library_sources l ON f.id=l.source WHERE f.owner=?`, owner)
	if err != nil {
		return AwayRoot{}, ErrUnavailable
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var base, raw string
		var paths []string
		if rows.Scan(&base, &raw) != nil || json.Unmarshal([]byte(raw), &paths) != nil || !validExclusions(paths) {
			return AwayRoot{}, ErrUnavailable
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
	slices.Sort(a.Exclude)
	a.Exclude = slices.Compact(a.Exclude)
	return a, nil
}
