package filesearch

import (
	"context"
	"crypto/rand"
	"path/filepath"
	"time"
)

type entry struct {
	relative, name, witness, chain string
	modified, downloaded           int64
}

func (s *Service) publish(ctx context.Context, v Source, batch []entry) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if ctx.Err() != nil || s.life.Err() != nil {
		return ErrMissing
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return ErrUnavailable
	}
	defer func() { _ = tx.Rollback() }()
	stmt, err := tx.PrepareContext(ctx, `INSERT INTO filename_entries
		(id,source,generation,relative,basename,folded,modified,witness,ancestors,identity,downloaded,first_seen)
		SELECT ?,id,generation,?,?,?,?,?,?,?,?,COALESCE((SELECT NULLIF(first_seen,0) FROM filename_entries
		 WHERE source=g.id AND generation=g.generation-1 AND identity=?),?)
		FROM filename_sources g WHERE id=? AND generation=? AND state='mapping'`)
	if err != nil {
		return ErrUnavailable
	}
	defer func() { _ = stmt.Close() }()
	now := time.Now().UnixNano()
	for _, r := range batch {
		key := fileIdentity(r.witness)
		res, e := stmt.ExecContext(ctx, rand.Text(), r.relative, r.name, folded(r.name), r.modified, r.witness, r.chain, key, r.downloaded, key, now, v.ID, v.Generation)
		if e != nil {
			return ErrUnavailable
		}
		if n, e := res.RowsAffected(); e != nil || n != 1 {
			return ErrMissing
		}
	}
	if tx.Commit() != nil {
		return ErrUnavailable
	}
	return nil
}

type Hit struct {
	Reader     string     `json:"reader,omitempty"`
	ID         string     `json:"id"`
	Source     string     `json:"source"`
	Generation int        `json:"generation"`
	Name       string     `json:"name"`
	Parent     string     `json:"parent"`
	Modified   time.Time  `json:"modified"`
	FirstSeen  *time.Time `json:"first_seen,omitempty"`
	Downloaded *time.Time `json:"downloaded,omitempty"`
	Native     bool       `json:"native,omitempty"`
}

type Page struct {
	Hits         []Hit        `json:"hits"`
	Next         string       `json:"next,omitempty"`
	Sources      []Source     `json:"sources"`
	Capabilities Capabilities `json:"capabilities"`
}

func optionalTime(ns int64) *time.Time {
	if ns == 0 {
		return nil
	}
	t := time.Unix(0, ns).UTC()
	return &t
}

// Native hints and saved rows enter the same scope, filters and keyset order.
// A hint never overwrites a saved row. The rowid fence freezes the portion
// already published while a long-running initial scan finishes in batches.
const rankedSQL = `WITH candidates AS (
 SELECT e.id,e.source,e.generation,e.relative,e.basename,e.folded,e.modified,e.witness,e.first_seen,e.downloaded,0 AS native
 FROM filename_entries e JOIN filename_sources g ON g.id=e.source AND g.generation=e.generation
 WHERE g.owner=?1 AND e.source IN (SELECT value FROM json_each(?2)) AND e.rowid<=?3
 UNION ALL
 SELECT value->>'ID',value->>'Source',value->>'Generation',value->>'Relative',value->>'Name',value->>'Folded',
        value->>'Modified',value->>'Witness',value->>'FirstSeen',value->>'Downloaded',1 FROM json_each(?4)
), ranked AS (
 SELECT *, CASE WHEN folded=?5 THEN 0 WHEN instr(folded,?5)=1 THEN 1 ELSE 2 END AS priority,
 CASE ?6 WHEN 'downloaded' THEN downloaded WHEN 'first_seen' THEN first_seen ELSE modified END AS stamp
 FROM candidates WHERE instr(folded,?5)>0 AND (?7='' OR substr(folded,-length(?7))=?7)
)
SELECT id,source,generation,relative,basename,modified,witness,first_seen,downloaded,native,priority
FROM ranked WHERE (?8 IS NULL OR stamp>=?8) AND (?9 IS NULL OR stamp<?9)
 AND ((?8 IS NULL AND ?9 IS NULL) OR ?6='modified' OR stamp<>0)
 AND (priority,-modified,id)>(?10,?11,?12)
ORDER BY priority,modified DESC,id LIMIT ?13`

func (s *Service) rankedLocked(ctx context.Context, q Request, view *lookup, after sortKey, page *Page) error {
	rows, err := s.DB.QueryContext(ctx, rankedSQL, view.owner, jsonText(view.ids), view.fence, jsonText(view.hints),
		q.Term, q.Date, q.Type, nanos(q.From), nanos(q.Before), after.rank, after.negativeTime, after.id, q.Limit+1)
	if err != nil {
		return ErrUnavailable
	}
	defer func() { _ = rows.Close() }()
	var last sortKey
	for rows.Next() {
		var h Hit
		var rel, witness string
		var ts, seen, downloaded int64
		var rank int
		if err := rows.Scan(&h.ID, &h.Source, &h.Generation, &rel, &h.Name, &ts, &witness, &seen, &downloaded, &h.Native, &rank); err != nil {
			return ErrUnavailable
		}
		if len(page.Hits) == q.Limit {
			page.Next = rand.Text()
			view.next, view.after = page.Next, last
			break
		}
		last = sortKey{rank, -ts, h.ID}
		if page.Capabilities.DesktopActions {
			h.Reader = indexedReader(h.Name, witness)
		}
		h.Parent = filepath.Dir(rel)
		if h.Parent == "." {
			h.Parent = ""
		}
		h.Modified = time.Unix(0, ts).UTC()
		h.FirstSeen, h.Downloaded = optionalTime(seen), optionalTime(downloaded)
		page.Hits = append(page.Hits, h)
	}
	if rows.Err() != nil {
		return ErrUnavailable
	}
	return nil
}
