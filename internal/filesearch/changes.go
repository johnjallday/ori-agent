package filesearch

import (
	"context"
	"crypto/rand"
	"database/sql"
	"time"
)

type previousEntry struct {
	entry
	id, previous         string
	firstSeen, relocated int64
}

func previousEntries(ctx context.Context, tx *sql.Tx, v Source, observed map[string]entry, full bool) (map[string]previousEntry, error) {
	query := `SELECT id,relative,basename,witness,ancestors,modified,downloaded,first_seen,previous_relative,relocated FROM filename_entries WHERE source=? AND generation=?`
	args := []any{v.ID, v.Generation}
	if !full {
		rels := make([]string, 0, len(observed))
		for rel := range observed {
			rels = append(rels, rel)
		}
		query += ` AND relative IN (SELECT value FROM json_each(?))`
		args = append(args, jsonText(rels))
	}
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	old := map[string]previousEntry{}
	for rows.Next() {
		var r previousEntry
		if err := rows.Scan(&r.id, &r.relative, &r.name, &r.witness, &r.chain, &r.modified, &r.downloaded, &r.firstSeen, &r.previous, &r.relocated); err != nil {
			return nil, err
		}
		old[r.relative] = r
	}
	return old, rows.Err()
}

// Commit only the delta, keeping the IDs and first-seen dates of unchanged
// files. Delete changed rows before inserting so even swaps are atomic. A
// replacement (different identity at the same name) inherits no history.
func (s *Service) applyChangesLocked(ctx context.Context, v Source, observed map[string]entry, full bool) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return ErrUnavailable
	}
	defer func() { _ = tx.Rollback() }()
	old, err := previousEntries(ctx, tx, v, observed, full)
	if err != nil {
		return ErrUnavailable
	}
	prior := map[string]previousEntry{}
	for rel, r := range old {
		if r.entry == observed[rel] {
			delete(observed, rel)
			continue
		}
		if key := fileIdentity(r.witness); key != "" {
			prior[key] = r
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM filename_entries WHERE id=?`, r.id); err != nil {
			return ErrUnavailable
		}
	}
	now := time.Now()
	for _, r := range observed {
		if r.relative == "" {
			continue
		}
		key := fileIdentity(r.witness)
		p := prior[key]
		if p.firstSeen == 0 {
			p.firstSeen = now.UnixNano()
		}
		if p.relative != "" && p.relative != r.relative {
			p.previous, p.relocated = p.relative, now.UnixNano()
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO filename_entries(id,source,generation,relative,basename,folded,modified,witness,ancestors,identity,downloaded,first_seen,previous_relative,relocated)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, rand.Text(), v.ID, v.Generation, r.relative, r.name, folded(r.name), r.modified, r.witness, r.chain, key, r.downloaded, p.firstSeen, p.previous, p.relocated)
		if err != nil {
			return ErrUnavailable
		}
	}
	if !full && len(observed) > 0 {
		var fits bool
		err := tx.QueryRowContext(ctx, `SELECT count(*)<=25000 AND COALESCE(sum(octet_length(relative)+octet_length(basename)+octet_length(folded)+octet_length(witness)+octet_length(ancestors)+96),0)<=16777216 FROM filename_entries WHERE source=? AND generation=?`, v.ID, v.Generation).Scan(&fits)
		if err != nil || !fits {
			return ErrLimit
		}
	}
	res, err := tx.ExecContext(ctx, `UPDATE filename_sources SET mapped_at=?, state=CASE WHEN ? THEN 'ready' ELSE state END, reason=CASE WHEN ? THEN '' ELSE reason END WHERE id=? AND generation=? AND background=1`, now.Unix(), full, full, v.ID, v.Generation)
	if err != nil {
		return ErrUnavailable
	}
	if n, e := res.RowsAffected(); e != nil || n != 1 || !s.current(v) {
		return ErrMissing
	}
	if tx.Commit() != nil {
		return ErrUnavailable
	}
	if len(prior) > 0 || len(observed) > 0 {
		s.forgetLocked(v.ID)
	}
	return nil
}
