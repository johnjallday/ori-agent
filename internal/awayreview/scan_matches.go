package awayreview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"

	"github.com/johnjallday/ori-agent/internal/fileparser"
	"github.com/johnjallday/ori-agent/internal/filesearch"
)

const matchPage = 12

// This is a private scan projection, not a Finding or a connection. Only
// inspection of one exact, current hit can populate Quotes.
type ScanMatches struct {
	Comparison *Comparison `json:"comparison,omitempty"`
	Criteria   Criteria    `json:"criteria"`
	Items      []ScanMatch `json:"items,omitempty"`
	Limited    bool        `json:"limited,omitempty"`
	Offset     int         `json:"offset,omitempty"`
	Next       int         `json:"next,omitempty"`
}

type ScanMatch struct {
	// A delivered citation follows the exact historical version and evidence,
	// even when an unchanged file is inventoried again. UI decisions still
	// require the short-lived stamp of the latest inventory.
	evidenceID string
	Manual     string               `json:"manual,omitempty"`
	NonMatch   bool                 `json:"non_match,omitempty"`
	Unchecked  bool                 `json:"unchecked,omitempty"`
	Change     string               `json:"change,omitempty"`
	Ref        FileRef              `json:"ref"`
	Key        string               `json:"key"`
	Name       string               `json:"name"`
	Path       string               `json:"path,omitempty"`
	Status     string               `json:"status"`
	Filename   []string             `json:"filename,omitempty"`
	Modified   string               `json:"modified,omitempty"`
	Text       bool                 `json:"text,omitempty"`
	Quotes     []fileparser.Passage `json:"quotes,omitempty"`
}

type savedHit struct {
	// Only a collection can show an earlier observation as unchecked when a
	// later authorized listing itself was partial. Never an edit authority.
	gap                                      bool
	row                                      int64
	scope, latest, version, evidence, change string
	contents                                 bool
}

// Version changes and forget erase the hit in the same transaction. Join
// the current inventory at the exact depth, not the mutable parser result.
const linkedHit = ` FROM away_scan_hits h JOIN away_files f USING(owner,scope,path,contents)
 WHERE h.owner=? AND h.run=?`

func (s *Service) hitPage(ctx context.Context, owner string, r Request) ([]savedHit, error) {
	var row int64
	if r.Citation != nil {
		row = r.Citation.Row
	}
	rows, err := s.db.QueryContext(ctx, `SELECT h.rowid,h.scope,h.contents,f.run,f.version,h.evidence,
	 coalesce((SELECT change FROM away_saved_links l WHERE l.owner=h.owner AND l.run=h.run AND l.scope=h.scope AND l.path=h.path AND l.contents=h.contents),'')`+linkedHit+`
	 AND (?=0 OR h.rowid=?) ORDER BY h.rowid LIMIT ? OFFSET ?`, owner, r.Review, row, row, matchPage+1, r.MatchOffset)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var hits []savedHit
	for rows.Next() {
		var h savedHit
		if err := rows.Scan(&h.row, &h.scope, &h.contents, &h.latest, &h.version, &h.evidence, &h.change); err != nil {
			return nil, err
		}
		hits = append(hits, h)
	}
	return hits, rows.Err()
}

func (s *Service) currentScanFile(ctx context.Context, owner, review string, folders []Folder, q Criteria, h savedHit, inspect bool) (ScanMatch, error) {
	index := slices.IndexFunc(folders, func(f Folder) bool {
		return f.Proof == h.scope && f.Contents == h.contents && f.Progress != nil && f.Problem == ""
	})
	if index < 0 {
		return ScanMatch{}, ErrChanged
	}
	var file filesearch.AwayFile
	if json.Unmarshal([]byte(h.version), &file) != nil {
		return ScanMatch{}, ErrChanged
	}
	live, err := s.load(ctx, owner)
	if err != nil {
		return ScanMatch{}, err
	}
	f := folders[index]
	if f.Key == chosenKey {
		if f.Proof != review || h.latest != review {
			return ScanMatch{}, ErrChanged
		}
	} else {
		last, err := s.latest(ctx, owner, live, &f)
		if err != nil || f.Contents != h.contents || f.Proof != h.scope {
			return ScanMatch{}, ErrChanged
		}
		if last.ID != h.latest {
			if !h.gap {
				return ScanMatch{}, ErrChanged
			}
			// A later interrupted visit might not have published a list at
			// all. Check the actual latest published inventory for gaps.
			var partial bool
			err := s.db.QueryRowContext(ctx, `SELECT problem<>? AND (problem<>'' OR unavailable>0) FROM away_coverage WHERE owner=? AND scope=? AND run=?`, revoked, owner, h.scope, last.ID).Scan(&partial)
			if err != nil || !partial {
				return ScanMatch{}, ErrChanged
			}
			// The file wasn't reached in the incomplete listing. Its original
			// proof, depth and exact version must still hold without interruption.
			if after, err := lastRestriction(ctx, s.db, owner, review, f.Selection); err != nil || after != 0 {
				return ScanMatch{}, ErrChanged
			}
		} else if h.contents && h.latest != review {
			after, err := lastRestriction(ctx, s.db, owner, review, f.Selection)
			if err != nil {
				return ScanMatch{}, err
			}
			if after != 0 {
				// Publishing a new inventory reassigns f.run before reading
				// anything. Only an actual read can lift a depth restriction.
				var read bool
				err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM away_seen p JOIN away_history h USING(owner,run)
				 WHERE p.owner=? AND p.scope=? AND p.path=? AND p.contents=1 AND p.priority=? AND p.status='readable'
				 AND NOT p.reused AND h.rowid>?)`, owner, h.scope, file.Path, finished, after).Scan(&read)
				if err != nil || !read {
					return ScanMatch{}, ErrChanged
				}
			}
		}
	}
	root, ok := s.current(ctx, owner, f.Selection)
	if !ok || !s.evidenceCurrent(ctx, root, f.Selection, file) {
		return ScanMatch{}, ErrChanged
	}
	item := ScanMatch{Change: h.change, Key: f.Key, Name: filepath.Base(file.Path),
		Ref: FileRef{Row: h.row, Stamp: digest(owner, review, q, f.Selection, h.latest, h.version, h.evidence)}}
	if inspect {
		item.evidenceID = digest(owner, review, q, f.Selection, h.version, h.evidence)
		item.Path = file.Path
	}
	return item, nil
}

func (s *Service) currentHit(ctx context.Context, owner, review string, folders []Folder, q Criteria, h savedHit, inspect bool) (ScanMatch, error) {
	item, err := s.currentScanFile(ctx, owner, review, folders, q, h, inspect)
	if err != nil {
		return ScanMatch{}, err
	}
	var evidence scanEvidence
	if json.Unmarshal([]byte(h.evidence), &evidence) != nil || (!h.contents && len(evidence.Quotes) > 0) {
		return ScanMatch{}, ErrChanged
	}
	// A forget or inventory change during lookup can revoke the link even
	// when the bytes on disk are unchanged (also for metadata-only hits).
	var linked bool
	err = s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1`+linkedHit+` AND h.rowid=? AND h.scope=? AND f.run=? AND f.version=? AND h.evidence=?)`, owner, review, h.row, h.scope, h.latest, h.version, h.evidence).Scan(&linked)
	if err != nil {
		return ScanMatch{}, err
	}
	if !linked {
		return ScanMatch{}, ErrChanged
	}
	item.Status, item.Filename, item.Modified, item.Text = evidence.Status, evidence.Filename, evidence.Modified, len(evidence.Quotes) > 0
	if inspect {
		item.Quotes = evidence.Quotes
	}
	return item, nil
}

func (s *Service) scanMatches(ctx context.Context, owner string, r Request) (*ScanMatches, error) {
	before, err := s.epoch(ctx, owner)
	if err != nil {
		return nil, err
	}
	var raw, criteria, saved string
	var result ScanMatches
	err = s.db.QueryRowContext(ctx, `SELECT folders,criteria,saved_scan
	 FROM away_history WHERE owner=? AND run=? AND outcome IN ('complete','interrupted')`, owner, r.Review).Scan(&raw, &criteria, &saved)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrChanged
	}
	if err == nil && !isScan(r.Review) && saved == "" {
		return nil, ErrChanged
	}
	if err == nil && criteria == "" {
		criteria = s.chosenCriteria(owner, r.Review)
		result.Comparison = s.chosenComparison(owner, r.Review)
	}
	if err != nil || criteria == "" {
		return nil, err // ordinary scan
	}
	var folders []Folder
	if json.Unmarshal([]byte(raw), &folders) != nil || json.Unmarshal([]byte(criteria), &result.Criteria) != nil || !result.Criteria.valid() {
		return nil, ErrChanged
	}
	if saved != "" {
		var visit savedVisit
		if json.Unmarshal([]byte(saved), &visit) != nil || digest(visit.Definition.Criteria) != digest(result.Criteria) {
			return nil, ErrChanged
		}
		folders = visit.scope(folders)
		result.Comparison = &visit.Comparison
	}
	// Anonymous rows from other folders in the same Away review say
	// nothing about the coverage of this question.
	for _, f := range folders {
		if err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM away_seen WHERE owner=? AND run=? AND scope=? AND path IS NULL)`, owner, r.Review, f.Proof).Scan(&result.Limited); err != nil {
			return nil, err
		}
		if result.Limited {
			break
		}
	}
	hits, err := s.hitPage(ctx, owner, r)
	if err != nil {
		return nil, err
	}
	result.Offset = r.MatchOffset
	if len(hits) > matchPage {
		result.Next = r.MatchOffset + matchPage
		hits = hits[:matchPage]
	}
	var shown []savedHit
	for _, h := range hits {
		item, err := s.currentHit(ctx, owner, r.Review, folders, result.Criteria, h, r.Citation != nil)
		if errors.Is(err, ErrChanged) && r.Citation == nil {
			result.Limited = true
			continue
		}
		if err != nil {
			return nil, err
		}
		result.Items = append(result.Items, item)
		shown = append(shown, h)
	}
	// The database epoch cannot see a manager or file replacement while
	// checking a later row. Revalidate the bounded page before publication.
	if len(hits) > 1 {
		for _, h := range shown {
			if _, err := s.currentHit(ctx, owner, r.Review, folders, result.Criteria, h, false); err != nil {
				return nil, err
			}
		}
	}
	after, err := s.epoch(ctx, owner)
	if err != nil || before != after || ctx.Err() != nil {
		return nil, ErrChanged
	}
	return &result, nil
}

func (s *Service) inspectMatch(ctx context.Context, owner string, r Request) (*ScanMatches, error) {
	return s.inspectCitation(ctx, owner, r, false)
}

func (s *Service) inspectCitation(ctx context.Context, owner string, r Request, delivered bool) (*ScanMatches, error) {
	matches, err := s.scanMatches(ctx, owner, r)
	if err != nil || matches == nil || len(matches.Items) != 1 {
		return nil, ErrChanged
	}
	ref := matches.Items[0].Ref
	if delivered {
		ref.Stamp = matches.Items[0].evidenceID
	}
	if ref != *r.Citation {
		return nil, ErrChanged
	}
	return matches, nil
}
