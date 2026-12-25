package awayreview

import (
	"context"
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

// WorkspaceIdea contains only a host-written reason and the selected folder
// key. No path, passage, project title, model output or creation authority.
type WorkspaceIdea struct {
	Interest string `json:"interest"`
	Evidence string `json:"evidence"`
	Folder   string `json:"folder"`
}

type ideaSource struct {
	row               int64
	version, category string
	file              filesearch.AwayFile
}

// Project markers are strong enough on their own. A single receipt or
// itinerary is a poor indication of an ongoing interest.
func (src ideaSource) idea() (interest, evidence string, needed int) {
	if m, ok := folderdigest.MatchMarker(filepath.Base(src.file.Path), false); ok {
		return string(m.Shape), m.Label + " found.", 1
	}
	switch strings.ToLower(src.category) {
	case "invoice", "receipt", "budget":
		return "finance", "Several files look like invoices, receipts or budgets.", 2
	case "itinerary":
		return "travel", "Several files look like itineraries.", 2
	}
	return "", "", 0
}

// Only the matching depth of this inventory can supply evidence, including
// observations reused by the existing reviewer. Read no excerpts or files.
// A correction overrides the observation within its own folder and depth.
const ideaQuery = `SELECT f.rowid, f.version, coalesce(d.value,json_extract(f.result,'$.category'),'')
 FROM away_files f LEFT JOIN away_decisions d ON d.owner=f.owner AND d.scope=f.scope
 AND d.path=f.path AND d.peer=f.path AND d.contents=f.contents AND d.field='category'
 WHERE f.owner=? AND f.scope=? AND f.run=? AND f.contents=? AND f.priority=? AND f.result<>''`

func (s *Service) ideaBatch(ctx context.Context, owner, run string, f Folder, after int64) ([]ideaSource, error) {
	rows, err := s.db.QueryContext(ctx, ideaQuery+` AND f.rowid>? ORDER BY f.rowid LIMIT ?`, owner, f.Proof, run, f.Contents, finished, after, candidateBatch)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var batch []ideaSource
	for rows.Next() {
		var src ideaSource
		if err := rows.Scan(&src.row, &src.version, &src.category); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(src.version), &src.file); err != nil {
			return nil, err
		}
		batch = append(batch, src)
	}
	return batch, rows.Err()
}

func (s *Service) workspaceIdeas(ctx context.Context, owner string, live session, folders []Folder) ([]WorkspaceIdea, error) {
	var ideas []WorkspaceIdea
	shown := map[string]bool{}
	for _, f := range folders {
		if f.Problem != "" || f.Earlier || f.Progress == nil || f.visit != live.ID || !slices.Contains(live.WorkspaceIdeas, f.Key) {
			continue
		}
		root, ok := s.current(ctx, owner, f.Selection)
		if !ok {
			continue
		}
		// One folder must establish an interest by itself. Keep only the
		// few witnesses needed to verify it, regardless of report pagination.
		proofs := map[string][]ideaSource{}
		var after int64
		for {
			batch, err := s.ideaBatch(ctx, owner, live.ID, f, after)
			if err != nil {
				return nil, err
			}
			for _, src := range batch {
				after = src.row
				interest, why, n := src.idea()
				if n == 0 || shown[interest] || !root.Current(ctx, src.file) {
					continue
				}
				proofs[interest] = append(proofs[interest], src)
				if len(proofs[interest]) < n {
					continue
				}
				shown[interest] = true
				ideas = append(ideas, WorkspaceIdea{Interest: interest, Evidence: why, Folder: f.Key})
			}
			if len(batch) < candidateBatch {
				break
			}
		}
		// A file may be replaced, forgotten or corrected during projection.
		// Fail closed even if an older observation had the same path.
		root, ok = s.current(ctx, owner, f.Selection)
		if !ok {
			return nil, nil
		}
		for id, sources := range proofs {
			if !shown[id] {
				continue
			}
			for _, src := range sources {
				var now ideaSource
				err := s.db.QueryRowContext(ctx, ideaQuery+` AND f.rowid=?`, owner, f.Proof, live.ID, f.Contents, finished, src.row).Scan(&now.row, &now.version, &now.category)
				if err != nil || now.version != src.version || now.category != src.category || !root.Current(ctx, src.file) {
					return nil, nil
				}
			}
		}
	}
	current, err := s.load(ctx, owner)
	if err != nil {
		return nil, err
	}
	if current.persisted != live.persisted {
		return nil, ErrChanged
	}
	return ideas, nil
}
