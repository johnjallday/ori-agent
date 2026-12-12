package filesearch

import (
	"context"
	"path/filepath"
	"strings"
	"time"
)

// resolveLocked accepts only an opaque saved row or short-lived verified
// native hit. The original identity, not the current occupant of that path,
// must still be visible under this owner's current grant.
func (s *Service) resolveLocked(ctx context.Context, owner, id string, gen int) (Source, entry, error) {
	if s.life.Err() != nil || owner == "" || id == "" || len(id) > 64 || gen < 1 {
		return Source{}, entry{}, ErrMissing
	}
	var source string
	var r entry
	err := s.DB.QueryRowContext(ctx, `SELECT e.source,e.relative,e.basename,e.modified,e.witness,e.ancestors FROM filename_entries e JOIN filename_sources g ON g.id=e.source AND g.generation=e.generation WHERE e.id=? AND g.owner=? AND e.generation=?`, id, owner, gen).Scan(&source, &r.relative, &r.name, &r.modified, &r.witness, &r.chain)
	if err != nil {
		for _, view := range s.lookups {
			if view.owner != owner || time.Now().After(view.expires) {
				continue
			}
			for _, h := range view.hints {
				if h.ID == id && h.Generation == gen {
					source, r = h.Source, h.entry()
				}
			}
		}
	}
	if source == "" || !allowedRelative(r.relative) || filepath.Base(r.relative) != r.name {
		return Source{}, entry{}, ErrMissing
	}
	ss, err := s.visibleSourcesLocked(ctx, owner)
	if err != nil {
		return Source{}, entry{}, ErrMissing
	}
	for _, v := range ss {
		if v.ID != source || v.Generation != gen || v.State == "offline" || v.State == "unavailable" || strings.Split(r.chain, "/")[0] != v.witness {
			continue
		}
		now, ok := inspect(v, r.relative)
		if ok && now.chain == r.chain && now.witness == r.witness && now.modified == r.modified {
			return v, r, nil
		}
	}
	return Source{}, entry{}, ErrMissing
}

// Act serializes final validation and handoff against withdrawal. No path,
// viewer or executable is supplied by the browser.
func (s *Service) Act(ctx context.Context, owner, id string, gen int, reveal bool) error {
	return s.ActLinked(ctx, owner, id, gen, reveal, "", "")
}

// ActLinked binds a workspace result to its original link. After unlinking,
// an independent personal grant must not keep that workspace action alive.
func (s *Service) ActLinked(ctx context.Context, owner, id string, gen int, reveal bool, workspace, link string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	v, r, err := s.resolveLocked(ctx, owner, id, gen)
	if err != nil {
		return err
	}
	if workspace != "" || link != "" {
		if v.Workspace == nil || v.Workspace.ID != workspace || v.Workspace.Link != link {
			return ErrMissing
		}
	}
	return dispatch(ctx, v, r, reveal, s.dispatch)
}

func (s *Service) OpenWorkspace(ctx context.Context, owner, id string, gen int, workspace, link string) (*WorkspaceMatch, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v, _, err := s.resolveLocked(ctx, owner, id, gen)
	if err != nil || v.Workspace == nil || v.Workspace.ID != workspace || v.Workspace.Link != link {
		return nil, ErrMissing
	}
	return v.Workspace, nil
}
