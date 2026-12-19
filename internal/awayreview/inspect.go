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
	Row   int64  `json:"row"`
	Stamp string `json:"stamp"`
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
	Edit      *FileEdit `json:"edit,omitempty"`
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
	if run.ID != "" {
		i := slices.IndexFunc(run.Selected, func(sel Selection) bool { return sel.Key == q.Key })
		if i < 0 || run.Selected[i].Proof != f.Proof {
			return View{}, ErrChanged
		}
		f.Selection = run.Selected[i]
		if err := s.coverage(ctx, owner, run.ID, &f); err != nil {
			return View{}, err
		}
		if f.Problem != "" {
			return View{}, ErrChanged
		}
	}
	if q.Ref == nil {
		if q.Source != "" {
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
			WHERE owner=? AND scope=? AND rowid=? AND ((?='' AND result<>'') OR (run=? AND contents=? AND priority>=?))`,
			owner, f.Proof, q.Ref.Row, run.ID, run.ID, f.Contents, finished))
		if errors.Is(err, sql.ErrNoRows) {
			return View{}, ErrChanged
		}
		if err != nil {
			return View{}, err
		}
		root, ok := s.current(ctx, owner, f.Selection)
		if !ok || r.ref(f.Proof) != *q.Ref {
			return View{}, ErrChanged
		}
		d, err := s.describe(ctx, owner, f.Selection, root, r)
		if err != nil {
			return View{}, err
		}
		if d.Ref != nil {
			if err := s.explain(ctx, owner, f.Selection, &d); err != nil {
				return View{}, err
			}
			d.Advice.AI = s.suggestion(ctx, owner, run, f.Selection, r, d)
		}
		if _, ok := s.current(ctx, owner, f.Selection); !ok || d.Ref == nil || !root.Current(ctx, r.file) {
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
		f.Findings = []Finding{d}
	}
	return View{Revision: s.revision, State: run.State, Folders: []Folder{f}}, nil
}
