package awayreview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
)

// One immutable visit within the ordinary session. Basis is per folder: a
// partial previous visit can prove a positive match but never its absence.
type savedVisit struct {
	Definition Definition        `json:"definition"`
	Previous   string            `json:"previous,omitempty"`
	Basis      map[string]string `json:"basis,omitempty"`
	Comparison
}

type Comparison struct {
	Name       string   `json:"name"`
	Question   string   `json:"question"`
	First      bool     `json:"first,omitempty"`
	Incomplete bool     `json:"incomplete,omitempty"`
	Revised    bool     `json:"revised,omitempty"`
	Omitted    []string `json:"omitted,omitempty"`
}

func (v savedVisit) scope(folders []Folder) []Folder {
	return slices.DeleteFunc(folders, func(f Folder) bool { return !slices.Contains(v.Definition.Folders, f.Key) })
}

func (run session) criteriaFor(key string) *Criteria {
	if run.Saved != nil && !slices.Contains(run.Saved.Definition.Folders, key) {
		return nil
	}
	return run.Criteria
}

func fullyChecked(f Folder) bool {
	p := f.Progress
	return f.Problem == "" && p != nil && p.Remaining+p.Incomplete+p.Unsupported+p.Unavailable == 0 && p.Warning == ""
}

// Resolve the exact owner edit in the transaction that admits this worker.
// Neither resume nor history consults the mutable definition again.
func (run *session) bindSaved(ctx context.Context, tx *sql.Tx, owner string) error {
	v := run.Saved
	ref := v.Definition.ScanRef
	var raw string
	err := tx.QueryRowContext(ctx, `SELECT definition FROM away_saved_scans WHERE owner=? AND id=? AND version=?`, owner, ref.ID, ref.Version).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrChanged
	}
	if err != nil {
		return err
	}
	var d Definition
	if json.Unmarshal([]byte(raw), &d) != nil || d.ScanRef != ref || !d.valid() {
		return ErrChanged
	}
	v.Definition, v.Name, v.Question = d, d.Name, d.Question
	run.Criteria = &v.Definition.Criteria
	for _, key := range d.Folders {
		if !slices.ContainsFunc(run.Selected, func(sel Selection) bool { return sel.Key == key }) {
			v.Omitted = append(v.Omitted, key)
		}
	}
	if len(v.Omitted) == len(d.Folders) || (isScan(run.ID) && len(run.Selected)+len(v.Omitted) != len(d.Folders)) {
		return ErrChanged
	}
	v.Incomplete = len(v.Omitted) != 0
	var folders, outcome string
	err = tx.QueryRowContext(ctx, `SELECT run,saved_scan,folders,outcome FROM away_history WHERE owner=?
	 AND json_extract(nullif(saved_scan,''),'$.definition.id')=? ORDER BY rowid DESC LIMIT 1`, owner, d.ID).Scan(&v.Previous, &raw, &folders, &outcome)
	if errors.Is(err, sql.ErrNoRows) {
		v.First = true
		return nil
	}
	if err != nil {
		return err
	}
	var previous savedVisit
	var scope []Folder
	if json.Unmarshal([]byte(raw), &previous) != nil || json.Unmarshal([]byte(folders), &scope) != nil {
		return ErrChanged
	}
	old := previous.Definition
	if old.Question != d.Question || digest(old.Criteria) != digest(d.Criteria) {
		v.Revised, v.Incomplete = true, true
		return nil
	}
	if !slices.Equal(old.Folders, d.Folders) || outcome != "complete" {
		v.Incomplete = true
	}
	v.Basis = make(map[string]string)
	for _, sel := range run.Selected {
		if run.criteriaFor(sel.Key) == nil {
			continue
		}
		i := slices.IndexFunc(scope, func(f Folder) bool { return f.Key == sel.Key && f.Proof == sel.Proof && f.Contents == sel.Contents })
		if i < 0 || sel.Key == chosenKey || !slices.Contains(old.Folders, sel.Key) || scope[i].Problem != "" || scope[i].Progress == nil {
			v.Incomplete = true
			continue
		}
		var lost bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM away_seen WHERE owner=? AND scope=? AND run=? AND path IS NULL)`, owner, sel.Proof, v.Previous).Scan(&lost); err != nil {
			return err
		}
		if outcome == "complete" && fullyChecked(scope[i]) && !lost {
			v.Basis[sel.Key] = "complete"
		} else {
			v.Basis[sel.Key] = "partial"
			v.Incomplete = true
		}
	}
	return nil
}

// Called after publishing the pinned inventory, in the same transaction.
// The version trigger has already removed every changed citation. Only
// reuse a complete hit and complete observation at this exact depth; mere
// presence in the ordinary inventory is never evidence for a question.
func (run session) reuseMatches(ctx context.Context, tx *sql.Tx, owner string, sel Selection) error {
	// A newer shallower visit or a change of seats can hide a still-stored
	// citation. A fresh grant may reread it, not silently revive the cache.
	var retired bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM away_history h,json_each(h.folders) j
	 WHERE h.owner=? AND h.rowid>(SELECT rowid FROM away_history WHERE owner=? AND run=?)
	 AND json_extract(j.value,'$.key')=? AND (json_extract(j.value,'$.proof')<>? OR json_extract(j.value,'$.contents')<>?
	 OR json_extract(j.value,'$.problem') IS NOT NULL))`, owner, owner, run.Saved.Previous, sel.Key, sel.Proof, sel.Contents).Scan(&retired); err != nil || retired {
		return err
	}
	status := "metadata"
	if sel.Contents {
		status = "readable"
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO away_scan_hits(owner,scope,run,path,contents,evidence)
	 SELECT h.owner,h.scope,?,h.path,h.contents,h.evidence FROM away_scan_hits h JOIN away_files f USING(owner,scope,path,contents)
	 WHERE h.owner=? AND h.scope=? AND h.contents=? AND h.run=? AND f.run=? AND f.priority=?
	 AND json_extract(h.evidence,'$.status')=? AND json_extract(nullif(f.result,''),'$.status')=?`, run.ID, owner, sel.Proof, sel.Contents, run.Saved.Previous, run.ID, unfinished, status, status)
	if err != nil {
		return err
	}
	for _, statement := range []string{
		`UPDATE away_files SET priority=?,reused=1`,
		`UPDATE away_seen SET priority=?,reused=1`,
	} {
		if _, err := tx.ExecContext(ctx, statement+` WHERE owner=? AND scope=? AND run=? AND contents=? AND path IN
		 (SELECT path FROM away_scan_hits WHERE owner=? AND scope=? AND run=? AND contents=?)`, finished, owner, sel.Proof, run.ID, sel.Contents, owner, sel.Proof, run.ID, sel.Contents); err != nil {
			return err
		}
	}
	return nil
}

func (run session) archiveSaved(ctx context.Context, tx *sql.Tx, owner string, folders []Folder) ([]byte, error) {
	v := *run.Saved
	if run.State != "complete" {
		v.Incomplete = true
	}
	for _, f := range folders {
		if run.criteriaFor(f.Key) == nil {
			continue
		}
		if !fullyChecked(f) {
			v.Incomplete = true
		}
		if f.Key == chosenKey || f.Problem != "" {
			continue
		}
		previous := v.Previous
		if v.Basis[f.Key] == "" {
			previous = ""
		}
		// A surviving hit is the exact same physical version. A membership
		// link without its hit means that version was replaced, not forgotten.
		_, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO away_saved_links(owner,run,scope,path,contents,change)
		 SELECT h.owner,h.run,h.scope,h.path,h.contents, CASE
		 WHEN old.run IS NOT NULL THEN 'unchanged' WHEN link.run IS NOT NULL THEN 'changed'
		 WHEN ? THEN 'new' ELSE '' END
		 FROM away_scan_hits h LEFT JOIN away_saved_links link ON link.owner=h.owner AND link.run=? AND link.scope=h.scope AND link.path=h.path AND link.contents=h.contents
		 LEFT JOIN away_scan_hits old ON old.owner=link.owner AND old.run=link.run AND old.scope=link.scope AND old.path=link.path AND old.contents=link.contents
		 WHERE h.owner=? AND h.run=? AND h.scope=?`, v.Basis[f.Key] == "complete", previous, owner, run.ID, f.Proof)
		if err != nil {
			return nil, err
		}
		if previous != "" && !v.Incomplete {
			// Do not infer deletion from a missing match or a file that was
			// unavailable this time. Keep showing the supported positives.
			err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM away_saved_links l WHERE owner=? AND run=? AND scope=? AND NOT EXISTS
			 (SELECT 1 FROM away_scan_hits h WHERE h.owner=l.owner AND h.scope=l.scope AND h.path=l.path AND h.contents=l.contents AND h.run=?))`, owner, previous, f.Proof, run.ID).Scan(&v.Incomplete)
			if err != nil {
				return nil, err
			}
		}
	}
	return json.Marshal(v)
}
