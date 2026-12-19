package awayreview

import (
	"context"
	"path/filepath"
)

// Decisions are a projection, not a second store of evidence. Downloads
// compares two current versions; a Desktop pin belongs to one physical item.
// A date found in text isn't permission to put a ticket on the notice board.
type Decision struct {
	version string
	Ref     FileRef  `json:"ref"`
	Peer    *FileRef `json:"peer,omitempty"`
	Path    string   `json:"path"`
	Related string   `json:"related,omitempty"`
	Title   string   `json:"title"`
	State   string   `json:"state"`
}

func followups(key string, d Finding, c Choices) []Decision {
	if d.Ref == nil {
		return nil
	}
	item := Decision{Ref: *d.Ref, Path: d.Path, State: "pending"}
	var items []Decision
	switch key {
	case "downloads":
		for _, m := range d.Matches {
			item.Peer, item.Related, item.Title, item.version = &m.Ref, m.Path, m.Kind, m.version
			item.State = "pending"
			if status := d.disposition[m.version]; status != "" {
				item.State = status
				if status == "completed" {
					item.Title = "Kept both downloads"
				}
			}
			items = append(items, item)
		}
	case "desktop":
		if filepath.Base(d.Path) != d.Path {
			return nil
		}
		switch {
		case c.Pinned:
			item.State, item.Title = "completed", "Kept on Desktop"
		case c.Desktop == "Review temporary clutter" || (c.CanGroup && len(d.Matches) > 0):
			item.Title = "Keep on Desktop?"
			if d.disposition[d.version] == "dismissed" {
				item.State = "dismissed"
			}
		default:
			return nil
		}
		items = append(items, item)
	}
	return items
}

// Bind both sides to the observations that were checked, not just their
// current names. Canonical order prevents simultaneous opposite-side edits
// from inserting two resolutions for a single comparison.
func (s *Service) resolveDecision(ctx context.Context, owner string, f Folder, r record, d Finding, edit FileEdit) error {
	if edit.Field != "" || edit.Value != "" {
		return ErrChanged
	}
	for _, item := range d.Decisions {
		if item.State != "pending" || (edit.Peer == nil) != (item.Peer == nil) || (item.Peer != nil && *item.Peer != *edit.Peer) {
			continue
		}
		status := "dismissed"
		if edit.Action == "keep-both" {
			if f.Key != "downloads" || item.Peer == nil {
				return ErrChanged
			}
			status = "completed"
		}
		a, b := r.version, r.version
		if item.Peer != nil {
			b = item.version
		}
		return changedOne(s.db.ExecContext(ctx, `INSERT OR IGNORE INTO away_decisions(owner,scope,contents,path,peer,field,value)
		 SELECT a.owner,a.scope,a.contents,min(a.path,b.path),max(a.path,b.path),'followup',? FROM away_files a
		 JOIN away_files b USING(owner,scope,contents,run)
		 WHERE a.owner=? AND a.scope=? AND a.contents=? AND a.run=? AND a.rowid=? AND a.version=? AND b.version=?`,
			status, owner, f.Proof, d.Contents, r.run, r.row, a, b))
	}
	return ErrChanged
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
	var desktop func(string) Choices
	if f.Key == "desktop" && s.host.Desktop != nil {
		desktop = s.host.Desktop(ctx, owner, scope)
	}
	seen := map[[2]int64]bool{}
	var after int64
	for {
		rows, err := s.db.QueryContext(ctx, `SELECT `+recordColumns+` FROM away_files f
		 WHERE owner=? AND scope=? AND run=? AND contents=? AND result<>'' AND rowid>?
		 AND EXISTS(SELECT 1 FROM away_seen v WHERE v.owner=f.owner AND v.scope=f.scope AND v.run=? AND v.path=f.path AND v.contents=f.contents AND (v.priority>=? OR v.run=f.run))
		 AND CASE WHEN ?='desktop' THEN instr(path,'/')=0 ELSE
		 EXISTS(SELECT 1 FROM away_files p WHERE p.owner=f.owner AND p.scope=f.scope AND p.run=f.run AND p.family=f.family AND p.path<>f.path)
		 OR json_extract(result,'$.understanding.reference') IS NOT NULL END ORDER BY rowid LIMIT ?`, owner, f.Proof, id, f.Contents, after, f.visit, finished, f.Key, candidateBatch)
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
			var c Choices
			if desktop != nil && d.Ref != nil {
				c = desktop(d.Path)
			}
			for _, item := range followups(f.Key, d, c) {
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
