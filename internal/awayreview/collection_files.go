package awayreview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/filesearch"
)

type collectionRow struct {
	savedHit
	fileRow                     int64
	uncertain                   bool
	review, key, status, choice string
}

type collectionDB interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

// Start with the pinned observations, not the current inventory: Away can
// include other folders and a stopped visit can have unchecked inventory.
// A positive clue is usable even on a partial read. A non-match is only
// offered after a complete check at the selected depth.
func collectionRows(ctx context.Context, db collectionDB, owner string, c *CollectionView, r CollectionRequest) ([]collectionRow, error) {
	var row int64
	if r.File != nil {
		row = r.File.Row
	}
	keys, err := json.Marshal(c.Source.Folders)
	if err != nil {
		return nil, err
	}
	// A gap cannot retire a positive or manual inclusion. Rank before
	// filtering membership so a later checked negative wins, even if the
	// older positive is the only row the client asked to inspect.
	carry := c.Source.Folders[0] != chosenKey && (c.Incomplete || len(c.Missing) > 0 || c.Outcome != "complete")
	rows, err := db.QueryContext(ctx, `WITH visits AS (
	 SELECT rowid AS seq,owner,run,folders FROM away_history WHERE owner=? AND run=?
	 UNION ALL SELECT rowid,owner,run,folders FROM away_history WHERE ? AND owner=?
	 AND json_extract(nullif(saved_scan,''),'$.definition.id')=? AND json_extract(nullif(saved_scan,''),'$.definition.version')=?
	 AND rowid < (SELECT rowid FROM away_history WHERE owner=? AND run=?)),
	 observations AS (
	 SELECT v.seq,v.run AS review,f.rowid AS file,h.rowid AS hit,p.status,p.change,json_extract(j.value,'$.key') AS folder,
	 h.rowid IS NULL AND NOT (p.priority=? AND p.status=CASE f.contents WHEN 1 THEN 'readable' ELSE 'metadata' END) AS uncertain
	 FROM visits v JOIN json_each(v.folders) j
	 JOIN away_files f ON f.owner=v.owner AND f.scope=json_extract(j.value,'$.proof') AND f.contents=json_extract(j.value,'$.contents')
	 LEFT JOIN away_seen p ON p.owner=f.owner AND p.run=v.run AND p.scope=f.scope AND p.path=f.path AND p.contents=f.contents
	 LEFT JOIN away_scan_hits h ON h.owner=f.owner AND h.run=v.run AND h.scope=f.scope AND h.path=f.path AND h.contents=f.contents
	 WHERE (p.rowid IS NOT NULL OR h.rowid IS NOT NULL) AND (?=0 OR f.rowid=?)
	 AND json_extract(j.value,'$.key') IN (SELECT value FROM json_each(?))
	 AND json_extract(j.value,'$.progress') IS NOT NULL AND json_extract(j.value,'$.problem') IS NULL),
	 checked AS (SELECT *, row_number() OVER(PARTITION BY file ORDER BY uncertain,seq DESC) AS rank FROM observations)
	 SELECT a.file,a.review,f.scope,f.contents,coalesce(a.status,''),a.folder,f.run,f.version,coalesce(a.hit,0),coalesce(h.evidence,''),coalesce(m.choice,''),a.uncertain,
	 CASE WHEN ? AND a.review=? AND l.change='new' AND a.change<>'changed' THEN 'new' ELSE '' END AS highlight
	 FROM checked a JOIN away_files f ON f.rowid=a.file
	 LEFT JOIN away_scan_hits h ON h.rowid=a.hit
	 LEFT JOIN away_saved_links l ON l.owner=f.owner AND l.scope=f.scope AND l.run=a.review AND l.path=f.path AND l.contents=f.contents
	 LEFT JOIN away_collection_choices m ON m.owner=f.owner AND m.collection=? AND m.scope=f.scope
	  AND substr(json_extract(f.version,'$.Witness'),1,length(m.object)+1)=m.object||':'
	 WHERE a.rank=1 AND (a.hit IS NOT NULL OR m.choice IS NOT NULL OR (a.review=? AND NOT a.uncertain))
	 AND (coalesce(m.choice,CASE WHEN h.rowid IS NULL THEN 'exclude' ELSE 'include' END)='exclude')=?
	 ORDER BY highlight DESC,a.file DESC LIMIT ? OFFSET ?`, owner, c.review, carry, owner, c.Scan, c.Source.Version, owner, c.review, finished, row, row, string(keys),
		c.comparable, c.review, c.ID, c.review, r.Others, matchPage+1, r.Offset)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var result []collectionRow
	for rows.Next() {
		var x collectionRow
		if err := rows.Scan(&x.fileRow, &x.review, &x.scope, &x.contents, &x.status, &x.key, &x.latest, &x.version, &x.row, &x.evidence, &x.choice, &x.uncertain, &x.change); err != nil {
			return nil, err
		}
		result = append(result, x)
	}
	return result, rows.Err()
}

func (s *Service) collectionItem(ctx context.Context, owner string, c *CollectionView, x collectionRow, inspect bool) (ScanMatch, error) {
	// SQL already required a published, non-revoked folder in this visit.
	folders := []Folder{{Selection: Selection{Key: x.key, Proof: x.scope, Contents: x.contents}, Progress: &Progress{}}}
	x.gap = x.review != c.review
	var item ScanMatch
	var err error
	if x.row != 0 {
		item, err = s.currentHit(ctx, owner, x.review, folders, c.Source.Criteria, x.savedHit, inspect)
	} else {
		item, err = s.currentScanFile(ctx, owner, x.review, folders, c.Source.Criteria, x.savedHit, true)
		item.NonMatch, item.Status = true, x.status
	}
	if err != nil {
		return ScanMatch{}, err
	}
	item.Manual = x.choice
	item.Unchecked = x.review != c.review || x.uncertain
	// A report citation does not authorize a choice, nor does a choice
	// authorize a later inventory or a different collection of this scan.
	item.Ref = FileRef{Row: x.fileRow, Stamp: digest(c.ID, c.Source.ScanRef, c.review, c.epoch, x.choice, item.Ref)}
	return item, nil
}

func (s *Service) collectionPage(ctx context.Context, owner string, r CollectionRequest, v View) (View, error) {
	c := v.Collection
	rows, err := collectionRows(ctx, s.db, owner, c, r)
	if err != nil {
		return View{}, err
	}
	m := &ScanMatches{Criteria: c.Source.Criteria, Offset: r.Offset}
	if len(rows) > matchPage {
		m.Next = r.Offset + matchPage
	}
	var shown []collectionRow
	for _, x := range rows[:min(len(rows), matchPage)] {
		item, err := s.collectionItem(ctx, owner, c, x, r.File != nil && r.Choice == "")
		if errors.Is(err, ErrChanged) && r.File == nil {
			m.Limited = true
			continue
		}
		if err != nil {
			return View{}, err
		}
		m.Items = append(m.Items, item)
		shown = append(shown, x)
	}
	if r.File != nil && (len(m.Items) != 1 || m.Items[0].Ref != *r.File || (r.Choice == "" && m.Items[0].NonMatch)) {
		return View{}, ErrChanged
	}
	if len(shown) > 1 {
		for _, x := range shown {
			if _, err := s.collectionItem(ctx, owner, c, x, false); err != nil {
				return View{}, err
			}
		}
	}
	// Recheck both the authorization epoch and the exact page after the
	// filesystem checks, atomically with any write. Never hold SQLite open
	// across manager lookups or APFS checks.
	if c.Source.Folders[0] == chosenKey && s.chosenVisit(owner, c.Source.ScanRef) != c.review {
		return View{}, ErrChanged
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return View{}, err
	}
	defer func() { _ = tx.Rollback() }()
	latest, _, err := s.collectionSource(ctx, tx, owner, r.ID, c)
	if err != nil || latest.review != c.review {
		return View{}, ErrChanged
	}
	current, err := collectionRows(ctx, tx, owner, c, r)
	if err != nil || !slices.Equal(rows, current) || ctx.Err() != nil {
		return View{}, ErrChanged
	}
	if r.Choice != "" {
		if m.Items[0].Unchecked {
			return View{}, ErrChanged
		}
		if err := applyChoice(ctx, tx, owner, r, rows[0]); err != nil {
			return View{}, err
		}
		// A delayed replay must fail even after Undo restores the old choice.
		if err := changedOne(tx.ExecContext(ctx, `UPDATE away_collections SET revision=? WHERE owner=? AND id=?`, uuid.NewString(), owner, r.ID)); err != nil {
			return View{}, err
		}
		return View{Revision: v.Revision}, tx.Commit()
	}
	v.Matches = m
	return v, nil
}

func applyChoice(ctx context.Context, tx *sql.Tx, owner string, r CollectionRequest, x collectionRow) error {
	var f filesearch.AwayFile
	if json.Unmarshal([]byte(x.version), &f) != nil || f.ObjectID() == "" {
		return ErrChanged
	}
	if r.Choice == "clear" && x.choice != "" {
		return changedOne(tx.ExecContext(ctx, `DELETE FROM away_collection_choices WHERE owner=? AND collection=? AND scope=? AND object=?`, owner, r.ID, x.scope, f.ObjectID()))
	}
	allowed := "include"
	if x.row != 0 {
		allowed = "exclude"
	}
	if x.choice != "" || r.Choice != allowed {
		return ErrChanged
	}
	return changedOne(tx.ExecContext(ctx, `INSERT INTO away_collection_choices(owner,collection,scope,object,choice) VALUES(?,?,?,?,?)`, owner, r.ID, x.scope, f.ObjectID(), r.Choice))
}
