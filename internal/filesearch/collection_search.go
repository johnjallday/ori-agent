package filesearch

import (
	"context"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/fileparser"
)

type CollectionSearch struct {
	Checked int                           `json:"checked"`
	Partial int                           `json:"partial"`
	Hits    map[string]fileparser.Passage `json:"hits"`
}

// Search only on explicit request. Intersect the current Library grants
// with the current collection before considering even a single passage.
// An index at a former path or of a previous version is not coverage.
func (s *Service) searchCollection(ctx context.Context, owner string, scope TagScope, v CollectionView, q CollectionRequest) (*CollectionSearch, error) {
	term := folded(strings.Join(strings.Fields(q.Term), " "))
	i := slices.IndexFunc(v.Collections, func(c CollectionSummary) bool { return c.ID == q.ID })
	if i < 0 || term == "" || utf8.RuneCountInString(q.Term) > 128 {
		return nil, ErrRequest
	}
	result := &CollectionSearch{Hits: map[string]fileparser.Passage{}}
	members := map[string]bool{}
	for _, version := range v.Collections[i].Members {
		members[version] = true
	}
	versions := map[string]string{}
	for _, file := range v.Files {
		if members[file.Version] {
			versions[filepath.Join(scope.Root.Path, file.Path)] = file.Version
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	sources, err := s.librarySourcesLocked(ctx, owner)
	if err != nil {
		return nil, err
	}
	for _, source := range sources {
		if source.State == "unavailable" || !overlap(source.root, scope.Root.Path) {
			continue
		}
		folder, idx, err := s.libraryFolderLocked(ctx, source)
		if err != nil {
			return nil, err
		}
		if folder.Epoch == "" {
			continue
		}
		for _, d := range idx.Files {
			full := filepath.Join(source.root, d.Path)
			version := versions[full]
			if version == "" || d.Changed == 0 || len(d.Text) == 0 || excludedPath(d.Path, folder.Exclude) {
				continue
			}
			if _, _, err := libraryReadContext(ctx, source, d, false); err != nil {
				continue
			}
			rel, err := filepath.Rel(scope.Root.Path, full)
			if err != nil {
				continue
			}
			f, ok := scope.Root.tagFile(ctx, rel)
			if !ok || tagDigest(f) != version || f.Witness != d.Witness || f.Changed != d.Changed {
				continue
			}
			delete(versions, full)
			result.Checked++
			if d.Status != "readable" {
				result.Partial++
			}
			for _, p := range d.Text {
				if strings.Contains(folded(p.Text), term) {
					result.Hits[version] = p
					break
				}
			}
		}
	}
	return result, nil
}
