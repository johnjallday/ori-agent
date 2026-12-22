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
	Others bool     `json:"others,omitempty"`
	Choice string   `json:"choice,omitempty"`
}

type CollectionView struct {
	Collection
	Source        Definition `json:"source"`
	Ended         string     `json:"ended,omitempty"`
	Outcome       string     `json:"outcome,omitempty"`
	Missing       []string   `json:"missing,omitempty"`
	review, epoch string
	Incomplete    bool `json:"incomplete,omitempty"`
	comparable    bool
}

func (s *Service) collection(ctx context.Context, owner string, live session, req Request) (View, error) {
	r := *req.Collection
	if r.Choice != "" && (req.Revision != s.revision || r.File == nil || (live.ID != "" && live.State != "complete")) {
		return View{}, ErrChanged
	}
	if r.Source != nil {
		if req.Revision != s.revision || !validLabel(r.Name, 80) || r.ID != "" || r.Offset != 0 || r.File != nil || r.Others {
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
		if r.File != nil || r.Offset != 0 || r.Others {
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
	if r.Choice != "" {
		return s.openCollection(ctx, owner, live, r, s.revision)
	}
	return s.readCollection(ctx, owner, live, r)
}

// Like history, a collection poll must never hold the command lock through
// ranking and filesystem checks while a worker can be reading independently.
func (s *Service) readCollection(ctx context.Context, owner string, live session, r CollectionRequest) (v View, err error) {
	revision := s.revision
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		if s.closed || revision != s.revision {
			v, err = View{}, ErrChanged
		}
	}()
	return s.openCollection(ctx, owner, live, r, revision)
}

// Only a visit of the current edit can populate the view. An old question
// remains in history but is never a fallback for the new one.
func (s *Service) collectionSource(ctx context.Context, db queryRower, owner, id string, expected *CollectionView) (CollectionView, []Folder, error) {
	c := CollectionView{Collection: Collection{ID: id}}
	var raw, version string
	err := db.QueryRowContext(ctx, `SELECT c.name,c.scan,d.definition,d.version,coalesce((SELECT stamp FROM away_epochs WHERE owner=c.owner),'')||':'||c.revision FROM away_collections c
	 JOIN away_saved_scans d ON d.owner=c.owner AND d.id=c.scan WHERE c.owner=? AND c.id=?`, owner, id).Scan(&c.Name, &c.Scan, &raw, &version, &c.epoch)
	if errors.Is(err, sql.ErrNoRows) {
		return c, nil, ErrChanged
	}
	if err != nil {
		return c, nil, err
	}
	if json.Unmarshal([]byte(raw), &c.Source) != nil || !c.Source.valid() || c.Source.ID != c.Scan || c.Source.Version != version {
		return c, nil, ErrChanged
	}
	if expected != nil && (expected.Source.ScanRef != c.Source.ScanRef || expected.epoch != c.epoch) {
		return c, nil, ErrChanged
	}
	if c.Source.Folders[0] == chosenKey {
		// The grant, including which saved edit it answered, never goes to disk.
		// The caller supplies its in-memory ID on transactional revalidation.
		var grant string
		if expected == nil {
			grant = s.chosenVisit(owner, c.Source.ScanRef)
		} else {
			grant = expected.review
		}
		err = db.QueryRowContext(ctx, `SELECT run,ended,outcome,folders FROM away_history WHERE owner=? AND run=?`, owner, grant).Scan(&c.review, &c.Ended, &c.Outcome, &raw)
	} else {
		err = db.QueryRowContext(ctx, `SELECT run,ended,outcome,folders,EXISTS(SELECT 1 FROM away_history prev
		 WHERE prev.owner=v.owner AND prev.run=json_extract(v.saved_scan,'$.previous')
		 AND json_extract(nullif(prev.saved_scan,''),'$.definition.version')=?) FROM away_history v WHERE owner=?
		 AND json_extract(nullif(saved_scan,''),'$.definition.id')=? AND json_extract(nullif(saved_scan,''),'$.definition.version')=?
		 ORDER BY rowid DESC LIMIT 1`, version, owner, c.Scan, version).Scan(&c.review, &c.Ended, &c.Outcome, &raw, &c.comparable)
	}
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

func (s *Service) openCollection(ctx context.Context, owner string, live session, r CollectionRequest, revision string) (View, error) {
	c, folders, err := s.collectionSource(ctx, s.db, owner, r.ID, nil)
	if err != nil {
		return View{}, err
	}
	v := View{Revision: revision, Collection: &c}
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
		last := session{ID: c.review}
		if key != chosenKey {
			last, err = s.latest(ctx, owner, live, &f)
			if err != nil && !errors.Is(err, ErrChanged) {
				return View{}, err
			}
		}
		if _, ok := s.current(ctx, owner, f.Selection); !ok || err != nil || last.ID == "" || f.Problem != "" || f.Contents != display.Contents {
			display.Problem = revoked
		}
		var lost bool
		if err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM away_seen WHERE owner=? AND run=? AND scope=? AND path IS NULL)`, owner, c.review, f.Proof).Scan(&lost); err != nil {
			return View{}, err
		}
		c.Incomplete = c.Incomplete || !fullyChecked(display) || lost
		v.Folders = append(v.Folders, display)
	}
	return s.collectionPage(ctx, owner, r, v)
}
