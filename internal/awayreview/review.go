package awayreview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/johnjallday/ori-agent/internal/filesearch"
)

const (
	newFile = iota
	unfinished
	finished
	retryNextTime
)

const revoked = "Skipped · folder or manager access changed."

// Normalize a suggestion key only within one manager's inventory. A similar
// name is evidence of a possible relationship, never of identical bytes.
var suffix = regexp.MustCompile(`(?i)(?:[ _.-]+(?:copy(?: [0-9]+)?|\([0-9]+\)|v[0-9]+|rev[0-9]*|draft|final|export(?: [0-9]+)?|edited))+$`)

func family(key, path string) string {
	name := strings.ToLower(filepath.Base(path))
	stem := strings.TrimSuffix(name, filepath.Ext(name))
	if key == "desktop" && (strings.HasPrefix(stem, "screenshot ") || strings.HasPrefix(stem, "screen shot ")) {
		return "screenshots"
	}
	return strings.TrimSpace(suffix.ReplaceAllString(stem, ""))
}

func (s *Service) current(ctx context.Context, owner string, sel Selection) (filesearch.AwayRoot, bool) {
	if ctx.Err() != nil {
		return filesearch.AwayRoot{}, false
	}
	scope, err := s.resolve(ctx, owner, sel.Key)
	return scope.Root, err == nil && scope.proof(owner, sel.Key) == sel.Proof
}

// Publish one immutable work list for this session and folder. A crash
// before commit has not begun any content reads; a crash afterwards never
// substitutes a later listing (or another version at the same path).
func (s *Service) inventory(ctx context.Context, owner, id string, sel Selection) (bool, error) {
	var problem string
	err := s.db.QueryRowContext(ctx, `SELECT problem FROM away_coverage WHERE owner=? AND scope=? AND run=?`, owner, sel.Proof, id).Scan(&problem)
	if err == nil {
		return problem != revoked, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	root, ok := s.current(ctx, owner, sel)
	if !ok {
		return false, s.skip(ctx, owner, id, sel)
	}
	current := func() bool { _, ok := s.current(ctx, owner, sel); return ok }
	files, err := root.Inventory(ctx, current)
	if ctx.Err() != nil {
		return false, ctx.Err()
	}
	if errors.Is(err, filesearch.ErrLink) || !current() {
		return false, s.skip(ctx, owner, id, sel)
	}
	if err != nil {
		problem = "Partial coverage · some items were unavailable or exceeded the folder limit."
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback() }()
	// Only a successful observation at this exact depth, including ctime,
	// can be reused. A previous content grant cannot enrich a metadata run.
	put, err := tx.PrepareContext(ctx, `INSERT INTO away_files(owner,scope,path,contents,version,modified,run,family,priority,result,reused)
	 VALUES(?,?,?,?,?,?,?,?,?,'',0) ON CONFLICT(owner,scope,path,contents) DO UPDATE SET
	 run=excluded.run,version=excluded.version,modified=excluded.modified,family=excluded.family,
	 priority=CASE WHEN version<>excluded.version THEN ? WHEN priority=? THEN ? ELSE ? END,
	 result=CASE WHEN version=excluded.version AND priority=? THEN result ELSE '' END,
	 reused=(version=excluded.version AND priority=?)`)
	if err != nil {
		return false, err
	}
	defer func() { _ = put.Close() }()
	for _, f := range files {
		version, err := json.Marshal(f)
		if err != nil {
			return false, err
		}
		if _, err = put.ExecContext(ctx, owner, sel.Proof, f.Path, sel.Contents, string(version), f.Modified, id, family(sel.Key, f.Path), newFile, newFile, finished, finished, unfinished, finished, finished); err != nil {
			return false, err
		}
	}
	if _, err = tx.ExecContext(ctx, `INSERT OR REPLACE INTO away_coverage(owner,scope,run,problem) VALUES(?,?,?,?)`, owner, sel.Proof, id, problem); err != nil {
		return false, err
	}
	return true, tx.Commit()
}

func (s *Service) skip(ctx context.Context, owner, id string, sel Selection) error {
	_, err := s.db.ExecContext(ctx, `INSERT OR REPLACE INTO away_coverage(owner,scope,run,problem) VALUES(?,?,?,?)`, owner, sel.Proof, id, revoked)
	return err
}

func (s *Service) pending(ctx context.Context, owner, id, proof string) ([]filesearch.AwayFile, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT version FROM away_files WHERE owner=? AND scope=? AND run=? AND priority<? ORDER BY priority,modified DESC,path LIMIT 16`, owner, proof, id, finished)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var batch []filesearch.AwayFile
	for rows.Next() {
		var raw string
		var f filesearch.AwayFile
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(raw), &f); err != nil {
			return nil, err
		}
		batch = append(batch, f)
	}
	return batch, rows.Err()
}

func (s *Service) reviewFiles(ctx context.Context, owner string, run session) error {
	for _, sel := range run.Selected {
		if err := s.reviewFolder(ctx, owner, run.ID, sel); err != nil {
			return err
		}
	}
	return ctx.Err()
}

func (s *Service) reviewFolder(ctx context.Context, owner, id string, sel Selection) error {
	ok, err := s.inventory(ctx, owner, id, sel)
	if err != nil || !ok {
		return err
	}
	for {
		batch, err := s.pending(ctx, owner, id, sel.Proof)
		if err != nil || len(batch) == 0 {
			return err
		}
		for _, f := range batch {
			root, ok := s.current(ctx, owner, sel)
			if !ok {
				return s.skip(ctx, owner, id, sel)
			}
			result := root.Observe(ctx, f, sel.Key, sel.Contents)
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if _, ok := s.current(ctx, owner, sel); !ok {
				return s.skip(ctx, owner, id, sel)
			}
			status := finished
			switch result.Status {
			case "skipped", "unreadable", "partial":
				status = retryNextTime
			}
			data, err := json.Marshal(result)
			if err != nil {
				return err
			}
			if _, err = s.db.ExecContext(ctx, `UPDATE away_files SET priority=?,result=? WHERE owner=? AND scope=? AND run=? AND path=? AND contents=?`, status, string(data), owner, sel.Proof, id, f.Path, sel.Contents); err != nil {
				return err
			}
		}
	}
}

func (s *Service) forget(ctx context.Context, owner string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	for _, q := range []string{`DELETE FROM away_files WHERE owner=?`, `DELETE FROM away_coverage WHERE owner=?`, `DELETE FROM away_sessions WHERE owner=?`} {
		if _, err = tx.ExecContext(ctx, q, owner); err != nil {
			return err
		}
	}
	return tx.Commit()
}
