package awayreview

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/google/uuid"
)

// Row is a lookup hint, not authority. SQLite can reuse it after a deletion.
// Bind the displayed result to its exact review, scope, depth and file version.
type FileRef struct {
	Review string `json:"review,omitempty"` // connection-only hint, never ordinary file authority
	Row    int64  `json:"row"`
	Stamp  string `json:"stamp"`
}

func (r record) ref(proof string) FileRef {
	data, _ := json.Marshal([]any{proof, r.run, r.file, r.finding})
	return FileRef{Row: r.row, Stamp: fmt.Sprintf("%x", sha256.Sum256(data))}
}

type FileRequest struct {
	Key       string    `json:"key"`
	Workspace string    `json:"workspace"`
	Offset    int       `json:"offset,omitempty"`
	Ref       *FileRef  `json:"ref,omitempty"`
	Source    string    `json:"source,omitempty"`
	Peer      *FileRef  `json:"peer,omitempty"`
	Edit      *FileEdit `json:"edit,omitempty"`
}

// The physical file can be unchanged when another process forgets the
// observation or narrows access during an explanation. Recheck both.
func (s *Service) currentObservation(ctx context.Context, owner string, f Folder, r record) bool {
	live, err := s.load(ctx, owner)
	if err != nil {
		return false
	}
	depth := f.Contents
	last, err := s.latest(ctx, owner, live, &f)
	if err != nil || last.ID != r.run || depth != f.Contents || f.Problem != "" {
		return false
	}
	var current record
	err = current.scan(s.db.QueryRowContext(ctx, `SELECT `+recordColumns+` FROM away_files
		WHERE owner=? AND scope=? AND rowid=? AND run=? AND result<>''`, owner, f.Proof, r.row, r.run))
	return err == nil && current.ref(f.Proof) == r.ref(f.Proof)
}

// A workspace can only narrow the local owner's review. In particular a new
// metadata run must not open a content record left over from an earlier run.
func (s *Service) inspect(ctx context.Context, owner string, run session, q FileRequest) (View, error) {
	if !slices.Contains(keys, q.Key) || q.Workspace == "" || q.Offset < 0 || q.Offset%pageSize != 0 {
		return View{}, ErrChanged
	}
	f := s.offer(ctx, owner, q.Key)
	if f.Problem != "" || f.Workspace != q.Workspace {
		return View{}, ErrChanged
	}
	live, original := run, q
	var hint *FileRef
	if q.Ref != nil && q.Ref.Review != "" {
		if q.Peer != nil {
			return View{}, ErrChanged
		}
		hint = q.Ref
		ref, err := s.connectionRef(ctx, owner, run, q)
		if err != nil {
			return View{}, err
		}
		q.Ref = &ref
	}
	state := run.State
	liveID := run.ID
	run, err := s.latest(ctx, owner, run, &f)
	if err != nil {
		return View{}, err
	}
	if run.ID != "" {
		if err := coverage(ctx, s.db, owner, run.ID, &f); err != nil {
			return View{}, err
		}
		if f.Problem != "" {
			return View{}, ErrChanged
		}
	}
	if q.Ref == nil {
		if q.Source != "" || q.Peer != nil {
			return View{}, ErrChanged
		}
		if err := s.project(ctx, owner, run, &f, q.Offset); err != nil {
			return View{}, err
		}
		if f.Problem != "" {
			return View{}, ErrChanged
		}
	} else {
		var r record
		err := r.scan(s.db.QueryRowContext(ctx, `SELECT `+recordColumns+` FROM away_files
			WHERE owner=? AND scope=? AND rowid=? AND run=? AND result<>'' AND (run<>? OR contents=?)`,
			owner, f.Proof, q.Ref.Row, run.ID, liveID, f.Contents))
		if errors.Is(err, sql.ErrNoRows) {
			return View{}, ErrChanged
		}
		if err != nil {
			return View{}, err
		}
		scope, err := s.resolve(ctx, owner, q.Key)
		if err != nil || scope.proof(owner, q.Key) != f.Proof || r.ref(f.Proof) != *q.Ref {
			return View{}, ErrChanged
		}
		if q.Peer != nil {
			if q.Key != "downloads" || q.Peer.Row <= 0 {
				return View{}, ErrChanged
			}
			r.target = q.Peer.Row
		}
		d, err := s.describe(ctx, owner, f.Selection, scope.Root, r)
		if err != nil {
			return View{}, err
		}
		if d.Ref != nil {
			if err := s.explain(ctx, owner, f.Selection, &d); err != nil {
				return View{}, err
			}
			d.Advice.AI = s.suggestion(ctx, owner, run, f.Selection, r, d)
		}
		if q.Peer != nil && !slices.ContainsFunc(d.Decisions, func(item Decision) bool { return item.Peer != nil && *item.Peer == *q.Peer }) {
			return View{}, ErrChanged
		}
		if _, ok := s.current(ctx, owner, f.Selection); !ok || d.Ref == nil || !scope.Root.Current(ctx, r.file) {
			return View{}, ErrChanged
		}
		if hint != nil {
			// Explanation may have waited on other workspace services. Check
			// the entire connection, not just this file, before returning text.
			ref, err := s.connectionRef(ctx, owner, live, original)
			if err != nil || ref != *q.Ref {
				return View{}, ErrChanged
			}
		} else if !s.currentObservation(ctx, owner, f, r) {
			return View{}, ErrChanged
		}
		if q.Edit != nil {
			if err := s.edit(ctx, owner, f, r, d, *q.Edit); err != nil {
				return View{}, err
			}
			s.revision = uuid.NewString()
			return View{Revision: s.revision}, nil
		}
		if d.Understanding != nil {
			for key := range d.Understanding.Sources {
				if key != q.Source {
					delete(d.Understanding.Sources, key)
				}
			}
		}
		if q.Source != "" && (d.Understanding == nil || d.Understanding.Sources[q.Source].Number == 0) {
			return View{}, ErrChanged
		}
		if hint != nil {
			d.Ref = hint // subsequent clicks must pass the same connection checks
		}
		f.Findings = []Finding{d}
	}
	return View{Revision: s.revision, State: state, Folders: []Folder{f}}, nil
}
