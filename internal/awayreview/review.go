package awayreview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"regexp"
	"strings"
	"time"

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
	if sel.Key == chosenKey {
		return s.chosenRoot(ctx, owner, sel)
	}
	scope, err := s.resolve(ctx, owner, sel.Key)
	return scope.Root, err == nil && scope.proof(owner, sel.Key) == sel.Proof
}

// Each batch uses its own short transaction. Never hold the app's single
// SQLite connection across access checks, filesystem I/O or parsing.
func (s *Service) stage(ctx context.Context, owner, key string, run session, files []filesearch.AwayFile) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := run.checkSession(ctx, tx, owner); err != nil {
		return err
	}
	put, err := tx.PrepareContext(ctx, `INSERT INTO away_inventory(owner,path,version,modified,family) VALUES(?,?,?,?,?)`)
	if err != nil {
		return err
	}
	defer func() { _ = put.Close() }()
	for _, f := range files {
		version, err := json.Marshal(f)
		if err != nil {
			return err
		}
		if _, err = put.ExecContext(ctx, owner, f.Path, string(version), f.Modified, family(key, f.Path)); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// One worker per profile. Discard any uncommitted staging from a crash.
func (s *Service) clearStage(ctx context.Context, owner string, run session) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM away_inventory WHERE owner=? AND (? OR EXISTS(SELECT 1 FROM away_sessions WHERE owner=? AND session=?))`, owner, !run.requiresClaim(), owner, run.persisted)
	return err
}

// Publish one immutable work list for this session and folder. A crash
// before commit has not begun any content reads; a crash afterwards never
// substitutes a later listing (or another version at the same path).
func (s *Service) inventory(ctx context.Context, owner string, run session, sel Selection) (bool, error) {
	id := run.ID
	if err := run.checkSession(ctx, s.db, owner); err != nil {
		return false, err
	}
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
		return false, s.skip(ctx, owner, run, sel)
	}
	current := func() bool {
		_, ok := s.current(ctx, owner, sel)
		return ok && run.checkSession(ctx, s.db, owner) == nil
	}
	if err = s.clearStage(ctx, owner, run); err != nil {
		return false, err
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		_ = s.clearStage(cleanup, owner, run)
	}()
	var stageErr error
	unavailable, err := root.Inventory(ctx, current, func(files []filesearch.AwayFile) error {
		stageErr = s.stage(ctx, owner, sel.Key, run, files)
		return stageErr
	})
	if stageErr != nil {
		return false, stageErr
	}
	if ctx.Err() != nil {
		return false, ctx.Err()
	}
	if errors.Is(err, filesearch.ErrLink) || !current() {
		return false, s.skip(ctx, owner, run, sel)
	}
	if err != nil {
		problem = "Partial coverage · some items were unavailable or exceeded the folder limit."
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback() }()
	if err := run.checkSession(ctx, tx, owner); err != nil {
		return false, err
	}
	// Only a successful observation at this exact depth, including ctime,
	// can be reused. A previous content grant cannot enrich a metadata run.
	// Preserve partial evidence for inspection until a retry replaces it.
	// Upgrade pre-citation results and ambiguous legacy reference prefixes
	// only during a newly approved content review.
	reusable := finished
	if run.criteriaFor(sel.Key) != nil {
		// A finished ordinary observation is not a search index. Recheck
		// even unchanged files within this new, one-time reading grant.
		reusable = -1
	} else if sel.Contents {
		if _, err = tx.ExecContext(ctx, `UPDATE away_files SET priority=? WHERE owner=? AND scope=? AND contents=1 AND priority=?
			AND json_extract(result,'$.status')='readable' AND (json_type(result,'$.understanding') IS NULL
			 OR (json_extract(result,'$.understanding.reference') IS NOT NULL AND json_extract(result,'$.understanding.reference_checked') IS NOT 1))`, unfinished, owner, sel.Proof, finished); err != nil {
			return false, err
		}
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO away_files(owner,scope,path,contents,version,modified,run,family,priority,result,reused)
	 SELECT owner,?,path,?,version,modified,?,family,?,'',0 FROM away_inventory WHERE owner=?
	 ON CONFLICT(owner,scope,path,contents) DO UPDATE SET
	 run=excluded.run,version=excluded.version,modified=excluded.modified,family=excluded.family,
	 priority=CASE WHEN version<>excluded.version THEN ? WHEN priority=? THEN ? ELSE ? END,
	 result=CASE WHEN version=excluded.version THEN result ELSE '' END,
	 reused=(version=excluded.version AND priority=?)`, sel.Proof, sel.Contents, id, newFile, owner, newFile, reusable, finished, unfinished, reusable)
	if err != nil {
		return false, err
	}
	if run.Saved != nil {
		if err := run.reuseMatches(ctx, tx, owner, sel); err != nil {
			return false, err
		}
	}
	if _, err = tx.ExecContext(ctx, `INSERT OR REPLACE INTO away_coverage(owner,scope,run,problem,unavailable) VALUES(?,?,?,?,?)`, owner, sel.Proof, id, problem, unavailable); err != nil {
		return false, err
	}
	return true, tx.Commit()
}

func (s *Service) skip(ctx context.Context, owner string, run session, sel Selection) error {
	return changedOne(s.db.ExecContext(ctx, `INSERT INTO away_coverage(owner,scope,run,problem) SELECT ?,?,?,?
		WHERE ? OR EXISTS(SELECT 1 FROM away_sessions WHERE owner=? AND session=?)
		ON CONFLICT(owner,scope) DO UPDATE SET run=excluded.run,problem=excluded.problem,
		unavailable=CASE WHEN run=excluded.run THEN unavailable ELSE 0 END`, owner, sel.Proof, run.ID, revoked, !run.requiresClaim(), owner, run.persisted))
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

var errPriority = errors.New("background priority unavailable")

// beginRead gives each attempt its own goroutine, including after a yield.
func (s *Service) reviewFiles(ctx context.Context, owner string, run session) error {
	if run.KeepRunning && !backgroundReader() {
		return errPriority
	}
	if run.chosen() {
		return s.reviewChosen(ctx, owner, run)
	}
	for _, sel := range run.Selected {
		if err := s.reviewFolder(ctx, owner, run, sel); err != nil {
			return err
		}
	}
	if run.AI != nil {
		return s.analyze(ctx, owner, run)
	}
	return ctx.Err()
}

func (s *Service) reviewFolder(ctx context.Context, owner string, run session, sel Selection) error {
	id := run.ID
	question := compileQuestion(run.criteriaFor(sel.Key))
	ok, err := s.inventory(ctx, owner, run, sel)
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
				return s.skip(ctx, owner, run, sel)
			}
			if err := run.checkSession(ctx, s.db, owner); err != nil {
				return err
			}
			result, passages := root.ObserveWithPassages(ctx, f, sel.Contents)
			var hit *scanEvidence
			if result.Status != "skipped" {
				hit = question.match(f, passages, result.Status == "partial")
				if hit != nil {
					hit.Status = result.Status
				}
			}
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if _, ok := s.current(ctx, owner, sel); !ok {
				return s.skip(ctx, owner, run, sel)
			}
			status := finished
			switch result.Status {
			case "skipped", "unreadable", "partial":
				status = retryNextTime
			}
			result.Checked = time.Now().UTC().Format(time.RFC3339Nano)
			data, err := json.Marshal(result)
			if err != nil {
				return err
			}
			if err = s.checkpoint(ctx, owner, run, sel, f.Path, status, string(data), hit); err != nil {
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
	// Read and release exactly the session being deleted. An activation
	// cannot enter the gap between this read and the forget transaction.
	run, err := s.loadFrom(ctx, tx, owner)
	if err != nil {
		return err
	}
	if run.Categories != nil && run.State != "complete" {
		if err := releaseCategories(ctx, tx, run); err != nil {
			return err
		}
	}
	for _, q := range []string{`DELETE FROM away_saved_links WHERE owner=?`, `DELETE FROM away_saved_scans WHERE owner=?`, `DELETE FROM away_connections WHERE owner=?`, `DELETE FROM away_sharing WHERE owner=?`, `DELETE FROM away_inventory WHERE owner=?`, `DELETE FROM away_learning WHERE owner=?`, `DELETE FROM away_files WHERE owner=?`, `DELETE FROM away_seen WHERE owner=?`, `DELETE FROM away_history WHERE owner=?`, `DELETE FROM away_coverage WHERE owner=?`, `DELETE FROM away_sessions WHERE owner=?`, `DELETE FROM away_epochs WHERE owner=?`} {
		if _, err = tx.ExecContext(ctx, q, owner); err != nil {
			return err
		}
	}
	return tx.Commit()
}
