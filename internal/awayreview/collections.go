package awayreview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"

	"github.com/google/uuid"
)

// Private owner projection only. Neither the Files index nor the workspace
// Library can resolve a collection ID or use it to obtain a grant.
type Collection struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Scan string `json:"scan"`
}

type CollectionRequest struct {
	ID     string   `json:"id,omitempty"`
	Name   string   `json:"name,omitempty"`
	Source *ScanRef `json:"source,omitempty"`
	Offset int      `json:"offset,omitempty"`
	File   *FileRef `json:"file,omitempty"`
}

type CollectionView struct {
	Collection
	Source  Definition `json:"source"`
	Ended   string     `json:"ended,omitempty"`
	Outcome string     `json:"outcome,omitempty"`
	Missing []string   `json:"missing,omitempty"`
	review  string
}

func (s *Service) collection(ctx context.Context, owner string, live session, req Request) (View, error) {
	r := *req.Collection
	if r.Source != nil {
		if req.Revision != s.revision || !validLabel(r.Name, 80) || r.ID != "" || r.Offset != 0 || r.File != nil {
			return View{}, ErrChanged
		}
		id := uuid.NewString()
		if err := changedOne(s.db.ExecContext(ctx, `INSERT INTO away_collections(owner,id,scan,name)
		 SELECT owner,?,id,? FROM away_saved_scans WHERE owner=? AND id=? AND version=?`, id, r.Name, owner, r.Source.ID, r.Source.Version)); err != nil {
			return View{}, err
		}
		return View{Revision: s.revision, Collection: &CollectionView{Collection: Collection{ID: id, Name: r.Name, Scan: r.Source.ID}}}, nil
	}
	if r.Name != "" || r.Offset < 0 || r.Offset%matchPage != 0 || (r.File != nil && (r.File.Row <= 0 || r.File.Review != "" || r.File.Stamp == "" || r.Offset != 0)) {
		return View{}, ErrChanged
	}
	if r.ID == "" {
		if r.File != nil || r.Offset != 0 {
			return View{}, ErrChanged
		}
		v := View{Revision: s.revision}
		rows, err := s.db.QueryContext(ctx, `SELECT id,name,scan FROM away_collections WHERE owner=? ORDER BY rowid DESC`, owner)
		if err != nil {
			return View{}, err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var c Collection
			if err := rows.Scan(&c.ID, &c.Name, &c.Scan); err != nil {
				return View{}, err
			}
			v.Collections = append(v.Collections, c)
		}
		return v, rows.Err()
	}
	return s.openCollection(ctx, owner, live, r)
}

// Only a visit of the current edit can populate the view. An old question
// remains in history but is never a fallback for the new one.
func (s *Service) collectionSource(ctx context.Context, owner, id string) (CollectionView, []Folder, error) {
	c := CollectionView{Collection: Collection{ID: id}}
	var raw, version string
	err := s.db.QueryRowContext(ctx, `SELECT c.name,c.scan,d.definition,d.version FROM away_collections c
	 JOIN away_saved_scans d ON d.owner=c.owner AND d.id=c.scan WHERE c.owner=? AND c.id=?`, owner, id).Scan(&c.Name, &c.Scan, &raw, &version)
	if errors.Is(err, sql.ErrNoRows) {
		return c, nil, ErrChanged
	}
	if err != nil {
		return c, nil, err
	}
	if json.Unmarshal([]byte(raw), &c.Source) != nil || !c.Source.valid() || c.Source.ID != c.Scan || c.Source.Version != version {
		return c, nil, ErrChanged
	}
	err = s.db.QueryRowContext(ctx, `SELECT run,ended,outcome,folders FROM away_history WHERE owner=?
	 AND json_extract(nullif(saved_scan,''),'$.definition.id')=? AND json_extract(nullif(saved_scan,''),'$.definition.version')=?
	 ORDER BY rowid DESC LIMIT 1`, owner, c.Scan, version).Scan(&c.review, &c.Ended, &c.Outcome, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return c, nil, nil
	}
	if err != nil {
		return c, nil, err
	}
	var folders []Folder
	if json.Unmarshal([]byte(raw), &folders) != nil {
		return c, nil, ErrChanged
	}
	return c, folders, nil
}

func (s *Service) openCollection(ctx context.Context, owner string, live session, r CollectionRequest) (View, error) {
	c, folders, err := s.collectionSource(ctx, owner, r.ID)
	if err != nil {
		return View{}, err
	}
	v := View{Revision: s.revision, Collection: &c}
	if c.review == "" {
		if r.File != nil {
			return View{}, ErrChanged
		}
		return v, nil
	}
	for _, key := range c.Source.Folders {
		i := slices.IndexFunc(folders, func(f Folder) bool { return f.Key == key })
		if i < 0 {
			c.Missing = append(c.Missing, key)
			continue
		}
		f := folders[i]
		display := Folder{Selection: Selection{Key: key, Contents: f.Contents}, Progress: f.Progress}
		last, err := s.latest(ctx, owner, live, &f)
		if err != nil && !errors.Is(err, ErrChanged) {
			return View{}, err
		}
		if _, ok := s.current(ctx, owner, f.Selection); !ok || err != nil || last.ID == "" || f.Problem != "" || f.Contents != display.Contents {
			display.Problem = revoked
		}
		v.Folders = append(v.Folders, display)
	}
	v.Matches, err = s.scanMatches(ctx, owner, Request{Review: c.review, MatchOffset: r.Offset, Citation: r.File})
	if err != nil || v.Matches == nil {
		return View{}, ErrChanged
	}
	// Collection citations are not interchangeable with report or AI actions.
	for i := range v.Matches.Items {
		ref := &v.Matches.Items[i].Ref
		ref.Stamp = digest(c.ID, c.Source.ScanRef, c.review, ref.Stamp)
	}
	if r.File != nil && (len(v.Matches.Items) != 1 || v.Matches.Items[0].Ref != *r.File) {
		return View{}, ErrChanged
	}
	latest, _, err := s.collectionSource(ctx, owner, r.ID)
	if err != nil || latest.Source.ScanRef != c.Source.ScanRef || latest.review != c.review {
		return View{}, ErrChanged
	}
	return v, nil
}
