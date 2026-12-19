package awayreview

import (
	"context"
	"path/filepath"
)

// Decisions are a projection, not a second store of evidence. Downloads
// compares two current versions; a Desktop pin belongs to one physical item.
// A date found in text isn't permission to put a ticket on the notice board.
type Decision struct {
	Ref     FileRef  `json:"ref"`
	Peer    *FileRef `json:"peer,omitempty"`
	Path    string   `json:"path"`
	Related string   `json:"related,omitempty"`
	Title   string   `json:"title"`
	State   string   `json:"state"`
}

func (s *Service) followups(ctx context.Context, owner string, scope Scope, key string, d Finding) []Decision {
	if d.Ref == nil {
		return nil
	}
	item := Decision{Ref: *d.Ref, Path: d.Path, State: "pending"}
	var items []Decision
	switch key {
	case "downloads":
		for _, m := range d.Matches {
			item.Peer, item.Related, item.Title = &m.Ref, m.Path, m.Kind
			items = append(items, item)
		}
	case "desktop":
		if filepath.Base(d.Path) != d.Path || s.host.Choices == nil {
			return nil
		}
		c := s.host.Choices(ctx, owner, key, scope, d.Path)
		switch {
		case c.Pinned:
			item.State, item.Title = "completed", "Kept on Desktop"
		case c.Desktop == "Review temporary clutter" || (c.Desktop == "" && len(d.Matches) > 0):
			item.Title = "Keep on Desktop?"
		default:
			return nil
		}
		items = append(items, item)
	}
	return items
}

// Decisions must not disappear or inflate as the user pages through files.
// Limit the scan to potential pairs and Workbench items. Finish each query
// before filesystem checks or workspace callbacks need the DB connection.
func (s *Service) collectDecisions(ctx context.Context, owner, id string, f *Folder) error {
	if f.Key == "documents" {
		return nil
	}
	scope, err := s.resolve(ctx, owner, f.Key)
	if err != nil || scope.proof(owner, f.Key) != f.Proof {
		f.Problem = revoked
		return nil
	}
	seen := map[[2]int64]bool{}
	var after int64
	for {
		rows, err := s.db.QueryContext(ctx, `SELECT `+recordColumns+` FROM away_files f
		 WHERE owner=? AND scope=? AND run=? AND contents=? AND priority>=? AND rowid>?
		 AND EXISTS(SELECT 1 FROM away_seen v WHERE v.owner=f.owner AND v.scope=f.scope AND v.run=? AND v.path=f.path AND v.contents=f.contents AND v.priority>=?)
		 AND CASE WHEN ?='desktop' THEN instr(path,'/')=0 ELSE
		 EXISTS(SELECT 1 FROM away_files p WHERE p.owner=f.owner AND p.scope=f.scope AND p.run=f.run AND p.family=f.family AND p.path<>f.path)
		 OR json_extract(result,'$.understanding.reference') IS NOT NULL END ORDER BY rowid LIMIT ?`, owner, f.Proof, id, f.Contents, finished, after, f.visit, finished, f.Key, candidateBatch)
		if err != nil {
			return err
		}
		var batch []record
		for rows.Next() {
			r := record{visit: f.visit}
			if err := r.scan(rows); err != nil {
				_ = rows.Close()
				return err
			}
			batch = append(batch, r)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		for _, r := range batch {
			after = r.row
			d, err := s.describe(ctx, owner, f.Selection, scope.Root, r)
			if err != nil {
				return err
			}
			for _, item := range s.followups(ctx, owner, scope, f.Key, d) {
				if item.Peer != nil {
					a, b := item.Ref.Row, item.Peer.Row
					pair := [2]int64{min(a, b), max(a, b)}
					if seen[pair] {
						continue
					}
					seen[pair] = true
				}
				f.Decisions = append(f.Decisions, item)
			}
		}
		if len(batch) < candidateBatch {
			break
		}
	}
	if _, ok := s.current(ctx, owner, f.Selection); !ok {
		f.Problem = revoked
	}
	return nil
}
