package awayreview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"

	"github.com/johnjallday/ori-agent/internal/filesearch"
)

type collectionRow struct {
	savedHit
	seen                        int64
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
	 checked AS (
	 SELECT p.rowid AS seen, h.rowid AS hit, json_extract(j.value,'$.key') AS folder,
	 row_number() OVER(PARTITION BY p.scope,p.path ORDER BY v.seq DESC) AS rank
	 FROM visits v JOIN json_each(v.folders) j
	 JOIN away_seen p ON p.owner=v.owner AND p.run=v.run AND p.scope=json_extract(j.value,'$.proof') AND p.contents=json_extract(j.value,'$.contents')
	 LEFT JOIN away_scan_hits h ON h.owner=p.owner AND h.scope=p.scope AND h.run=p.run AND h.path=p.path AND h.contents=p.contents
	 WHERE p.path IS NOT NULL AND json_extract(j.value,'$.key') IN (SELECT value FROM json_each(?))
	 AND json_extract(j.value,'$.progress') IS NOT NULL AND json_extract(j.value,'$.problem') IS NULL
	 AND (h.rowid IS NOT NULL OR (p.priority=? AND p.status=CASE p.contents WHEN 1 THEN 'readable' ELSE 'metadata' END)))
	 SELECT p.rowid,p.run,p.scope,p.contents,p.status,a.folder,f.run,f.version,coalesce(h.rowid,0),coalesce(h.evidence,''),coalesce(m.choice,''),
	 CASE WHEN ? AND p.run=? AND l.change='new' AND p.change<>'changed' THEN 'new' ELSE '' END AS highlight
	 FROM checked a JOIN away_seen p ON p.rowid=a.seen JOIN away_files f USING(owner,scope,path,contents)
	 LEFT JOIN away_scan_hits h ON h.rowid=a.hit
	 LEFT JOIN away_saved_links l ON l.owner=p.owner AND l.scope=p.scope AND l.run=p.run AND l.path=p.path AND l.contents=p.contents
	 LEFT JOIN away_collection_choices m ON m.owner=p.owner AND m.collection=? AND m.scope=p.scope
	  AND substr(json_extract(f.version,'$.Witness'),1,length(m.object)+1)=m.object||':'
	 WHERE a.rank=1 AND (?=0 OR p.rowid=?) AND (p.run=? OR a.hit IS NOT NULL OR m.choice IS NOT NULL)
	 AND (coalesce(m.choice,CASE WHEN h.rowid IS NULL THEN 'exclude' ELSE 'include' END)='exclude')=?
	 ORDER BY highlight DESC,p.rowid DESC LIMIT ? OFFSET ?`, owner, c.review, carry, owner, c.Scan, c.Source.Version, owner, c.review, string(keys), finished,
		c.comparable, c.review, c.ID, row, row, c.review, r.Others, matchPage+1, r.Offset)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var result []collectionRow
	for rows.Next() {
		var x collectionRow
		if err := rows.Scan(&x.seen, &x.review, &x.scope, &x.contents, &x.status, &x.key, &x.latest, &x.version, &x.row, &x.evidence, &x.choice, &x.change); err != nil {
			return nil, err
		}
		result = append(result, x)
	}
	return result, rows.Err()
}

func (s *Service) collectionItem(ctx context.Context, owner string, c *CollectionView, x collectionRow, inspect bool) (ScanMatch, error) {
	// SQL already required a published, non-revoked folder in this visit.
	folders := []Folder{{Selection: Selection{Key: x.key, Proof: x.scope, Contents: x.contents}, Progress: &Progress{}}}
	if x.review != c.review && c.listingGap[x.scope] {
		x.gap = c.review
	}
	var item ScanMatch
	var err error
	if x.row != 0 {
		item, err = s.currentHit(ctx, owner, x.review, folders, c.Source.Criteria, x.savedHit, inspect)
	} else {
		item, err = s.currentScanFile(ctx, owner, x.review, folders, c.Source.Criteria, x.savedHit, false)
		item.NonMatch, item.Status = true, x.status
	}
	if err != nil {
		return ScanMatch{}, err
	}
	item.Manual = x.choice
	item.Unchecked = x.review != c.review
	// A report citation does not authorize a choice, nor does a choice
	// authorize a later inventory or a different collection of this scan.
	item.Ref = FileRef{Row: x.seen, Stamp: digest(c.ID, c.Source.ScanRef, c.review, c.epoch, x.choice, item.Ref)}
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
		if rows[0].review != c.review {
			return View{}, ErrChanged
		}
		if err := applyChoice(ctx, tx, owner, r, rows[0]); err != nil {
			return View{}, err
		}
		return View{Revision: s.revision}, tx.Commit()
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
	if x.choice != "" || !((r.Choice == "include" && x.row == 0) || (r.Choice == "exclude" && x.row != 0)) {
		return ErrChanged
	}
	return changedOne(tx.ExecContext(ctx, `INSERT INTO away_collection_choices(owner,collection,scope,object,choice) VALUES(?,?,?,?,?)`, owner, r.ID, x.scope, f.ObjectID(), r.Choice))
}
