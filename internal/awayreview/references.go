package awayreview

import (
	"context"
	"path/filepath"

	"github.com/johnjallday/ori-agent/internal/filesearch"
)

// The report gets counts only. Rows are a local-owner projection, never
// connection sources or inputs to a manager, and contain no excerpt or path.
type ReferenceIndex struct {
	Approved   bool           `json:"approved"`
	Incomplete bool           `json:"incomplete"`
	Count      int            `json:"count"`
	Items      []ReferenceRow `json:"items,omitempty"`
	Next       int            `json:"next,omitempty"`
}

type ReferenceRow struct {
	Reference string  `json:"reference"`
	Filename  string  `json:"filename"`
	Key       string  `json:"key"`
	Workspace string  `json:"workspace"`
	Ref       FileRef `json:"ref"`
	Page      int     `json:"page,omitempty"`
	Passage   int     `json:"passage"`
}

type ReferenceFilter struct {
	Offset int `json:"offset,omitempty"`
}

const referencePage = 32

func (q ReferenceFilter) valid() bool {
	return q.Offset >= 0 && q.Offset%referencePage == 0
}

func (s *Service) privateReferences(ctx context.Context, owner string, v View, visits []participant, q *ReferenceFilter) error {
	idx := v.References
	var displayed []func() bool
	for _, p := range visits {
		f := p.folder
		err := s.eachReference(ctx, owner, v.Review, p, func(root filesearch.AwayRoot, r record, code string) error {
			idx.Count++
			if q == nil || idx.Count <= q.Offset {
				return nil
			}
			if len(idx.Items) == referencePage {
				idx.Next = q.Offset + referencePage
				return nil
			}
			source := r.finding.Understanding.Sources["reference"]
			idx.Items = append(idx.Items, ReferenceRow{
				Reference: code, Filename: filepath.Base(r.file.Path), Key: f.Key, Workspace: f.Workspace,
				Ref: r.ref(f.Proof), Page: source.Page, Passage: source.Number,
			})
			version := r.file
			displayed = append(displayed, func() bool { return root.Current(ctx, version) })
			return nil
		})
		if err != nil {
			return err
		}
	}
	// History yields the command lock. A manager, review depth or file can
	// change independently while later folders are checked.
	live, err := s.load(ctx, owner)
	if err != nil {
		return err
	}
	for _, p := range visits {
		f := s.offer(ctx, owner, p.folder.Key)
		last, err := s.latest(ctx, owner, live, &f)
		if err != nil || last.ID != p.latest || f.Proof != p.folder.Proof || !f.Contents || f.Problem != "" {
			return ErrChanged
		}
	}
	for _, current := range displayed {
		if !current() {
			return ErrChanged
		}
	}
	var epoch string
	if err := s.db.QueryRowContext(ctx, `SELECT coalesce((SELECT stamp FROM away_epochs WHERE owner=?),'')`, owner).Scan(&epoch); err != nil {
		return err
	}
	if epoch != v.Discovery.epoch {
		return ErrChanged
	}
	return ctx.Err()
}
