package awayreview

import (
	"context"
	"path/filepath"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/filesearch"
)

// The report gets counts only. Rows are a local-owner projection, never
// connection sources or inputs to a manager, and contain no excerpt or path.
type ReferenceIndex struct {
	Chosen     bool              `json:"chosen,omitempty"`
	Approved   bool              `json:"approved"`
	Incomplete bool              `json:"incomplete"`
	Count      int               `json:"count"`
	Workspaces map[string]string `json:"workspaces,omitempty"`
	Matched    int               `json:"matched,omitempty"`
	Previous   int               `json:"previous,omitempty"`
	Items      []ReferenceRow    `json:"items,omitempty"`
	Next       int               `json:"next,omitempty"`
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
	Offset int    `json:"offset,omitempty"`
	Search string `json:"search,omitempty"`
	Key    string `json:"key,omitempty"`
}

const referencePage = 32

func (q ReferenceFilter) valid() bool {
	return q.Offset >= 0 && q.Offset%referencePage == 0 && (q.Key == "" || slices.Contains(keys, q.Key))
}

func (s *Service) privateReferences(ctx context.Context, owner string, v View, visits []participant, q *ReferenceFilter) error {
	before, err := s.epoch(ctx, owner)
	if err != nil {
		return err
	}
	idx := v.References
	idx.Chosen = slices.ContainsFunc(v.Folders, func(f Folder) bool { return f.Key == chosenKey })
	// Keep only metadata witnesses until the final cross-folder check, not
	// observations, passages or a second list of display rows.
	versions := make(map[string][]filesearch.AwayFile)
	var search string
	if q != nil {
		idx.Workspaces = make(map[string]string)
		search = strings.ToLower(strings.TrimSpace(q.Search))
		idx.Previous = max(0, q.Offset-referencePage)
	}
	for _, p := range visits {
		f := p.folder
		if q != nil && f.Key != chosenKey {
			idx.Workspaces[f.Key] = f.WorkspaceName
		}
		err := s.eachReference(ctx, owner, v.Review, p, func(_ filesearch.AwayRoot, r record, code string) error {
			versions[f.Key] = append(versions[f.Key], r.file)
			idx.Count++
			if q == nil || (q.Key != "" && q.Key != f.Key) {
				return nil
			}
			name := filepath.Base(r.file.Path)
			if search != "" && !strings.Contains(strings.ToLower(name), search) && !strings.Contains(strings.ToLower(code), search) {
				return nil
			}
			idx.Matched++
			if idx.Matched <= q.Offset {
				return nil
			}
			if len(idx.Items) == referencePage {
				idx.Next = q.Offset + referencePage
				return nil
			}
			source := r.finding.Understanding.Sources["reference"]
			idx.Items = append(idx.Items, ReferenceRow{
				Reference: code, Filename: name, Key: f.Key, Workspace: f.Workspace,
				Ref: r.ref(f.Proof), Page: source.Page, Passage: source.Number,
			})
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
		f := p.folder
		if f.Key != chosenKey {
			f = s.offer(ctx, owner, p.folder.Key)
			last, err := s.latest(ctx, owner, live, &f)
			if err != nil || last.ID != p.latest || f.Proof != p.folder.Proof || !f.Contents || f.Problem != "" {
				return ErrChanged
			}
		}
		root, ok := s.current(ctx, owner, f.Selection)
		if !ok || f.WorkspaceName != p.folder.WorkspaceName {
			return ErrChanged
		}
		for _, version := range versions[f.Key] {
			if !s.evidenceCurrent(ctx, root, f.Selection, version) {
				return ErrChanged
			}
		}
	}
	if idx.Chosen {
		s.chosen.mu.Lock()
		if g := s.chosen.byRun[v.Review]; g == nil || len(g.stale) > 0 {
			idx.Incomplete = true
		}
		s.chosen.mu.Unlock()
	}
	after, err := s.epoch(ctx, owner)
	if err != nil {
		return err
	}
	if after != before {
		return ErrChanged
	}
	return ctx.Err()
}
