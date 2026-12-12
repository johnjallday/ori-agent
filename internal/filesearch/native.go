package filesearch

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// candidate is a private SQLite projection. Never send a native path, file
// identity or the ancestor chain to a client.
type candidate struct {
	ID, Source, Relative, Name, Folded, Witness string
	Generation                                  int
	Modified, FirstSeen, Downloaded             int64
	chain                                       string
}

func (c candidate) entry() entry {
	return entry{relative: c.Relative, name: c.Name, witness: c.Witness, chain: c.chain, modified: c.Modified, downloaded: c.Downloaded}
}

// A wedged provider must not serialize local searches, grant changes or
// shutdown. Admit only one native call at a time, and discard late replies.
func (s *Service) nativePaths(ctx context.Context, roots []string, term string) []string {
	if len(roots) == 0 {
		return nil
	}
	select {
	case s.nativeBusy <- struct{}{}:
	default:
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 220*time.Millisecond)
	defer cancel()
	done := make(chan []string, 1)
	provider := s.Native
	go func() {
		paths, err := provider(ctx, roots, term)
		<-s.nativeBusy
		if err != nil || ctx.Err() != nil {
			paths = nil
		}
		done <- paths[:min(len(paths), maxNative)]
	}()
	select {
	case <-s.life.Done():
	case <-ctx.Done():
	case paths := <-done:
		return paths
	}
	return nil
}

// Require exact components. filepath.Clean must never turn a rejected path
// into a permissible one. The host adapter checks every component on disk.
func allowedRelative(rel string) bool {
	if !filepath.IsLocal(rel) || len(rel) > 4096 || filepath.Clean(rel) != rel {
		return false
	}
	parts := strings.Split(rel, string(filepath.Separator))
	if len(parts) > 33 {
		return false
	}
	for i, name := range parts {
		if strings.HasPrefix(name, ".") || !goodName(name) || len(name) > 255 || (i < len(parts)-1 && skipDirectory(name)) {
			return false
		}
	}
	return true
}

func (s *Service) verifyHints(ctx context.Context, view *lookup, sources []Source, paths []string, term string) error {
	seen := map[string]bool{}
	for _, path := range paths {
		if ctx.Err() != nil {
			return ErrUnavailable
		}
		if !filepath.IsAbs(path) || filepath.Clean(path) != path || !strings.Contains(folded(filepath.Base(path)), term) {
			continue
		}
		for _, v := range sources {
			if v.State == "offline" || !slices.Contains(view.ids, v.ID) {
				continue
			}
			rel, err := filepath.Rel(v.root, path)
			if err != nil || !allowedRelative(rel) {
				continue
			}
			r, ok := inspect(v, rel)
			if !ok {
				continue
			}
			identity := fileIdentity(r.witness)
			if identity == "" || seen[identity] {
				continue
			}
			seen[identity] = true
			var stored int
			err = s.DB.QueryRowContext(ctx, `SELECT 1 FROM filename_entries WHERE source=?1 AND generation=?2 AND relative=?3
				UNION ALL SELECT 1 FROM filename_entries WHERE source=?1 AND generation=?2 AND identity=?4 LIMIT 1`, v.ID, v.Generation, rel, identity).Scan(&stored)
			if err == nil {
				continue
			}
			if !errors.Is(err, sql.ErrNoRows) {
				return ErrUnavailable
			}
			id := s.hintID(view.owner, v, r)
			view.hints = append(view.hints, candidate{ID: id, Source: v.ID, Generation: v.Generation, Relative: rel, Name: r.name, Folded: folded(r.name), Witness: r.witness, Modified: r.modified, Downloaded: r.downloaded, chain: r.chain})
		}
	}
	return nil
}

// Find hands a selection to Files by opaque ID. Retain that ID across a
// fresh lookup only for an identical, independently verified observation.
func (s *Service) hintID(owner string, v Source, r entry) string {
	for _, view := range s.lookups {
		if view.owner != owner || time.Now().After(view.expires) {
			continue
		}
		for _, h := range view.hints {
			if h.Source == v.ID && h.Generation == v.Generation && h.entry() == r {
				return h.ID
			}
		}
	}
	return rand.Text()
}

func (view lookup) stillVerified(sources []Source) bool {
	for _, h := range view.hints {
		i := slices.IndexFunc(sources, func(v Source) bool { return v.ID == h.Source && v.Generation == h.Generation })
		if i < 0 {
			return false
		}
		if r, ok := inspect(sources[i], h.Relative); !ok || r != h.entry() {
			return false
		}
	}
	return true
}
