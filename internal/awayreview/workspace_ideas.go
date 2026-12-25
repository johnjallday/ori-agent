package awayreview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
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
func ideaFor(path, category string) (interest, evidence string, needed int) {
	if m, ok := folderdigest.MatchMarker(filepath.Base(path), false); ok {
		return string(m.Shape), m.Label + " found.", 1
	}
	switch strings.ToLower(category) {
	case "invoice", "receipt", "budget":
		return "finance", "Several files look like invoices, receipts or budgets.", 2
	case "note":
		return "notes", "Several files look like notes.", 2
	case "itinerary":
		return "travel", "Several files look like itineraries.", 2
	}
	return "", "", 0
}

// A correction overrides the observation within its own folder and depth.
const ideaCategory = `coalesce(d.value,json_extract(f.result,'$.category'),'')`
const ideaFrom = ` FROM away_files f LEFT JOIN away_decisions d ON d.owner=f.owner AND d.scope=f.scope
 AND d.path=f.path AND d.peer=f.path AND d.contents=f.contents AND d.field='category'
 WHERE f.owner=? AND f.scope=? AND f.run=? AND f.contents=? AND f.priority=? AND f.result<>''`

// Select a few witnesses once under the review worker's resource and input
// controls. Keep only row numbers in the live session, never a second copy of
// filenames, content or history. Reused observations count at the same depth.
const witnessesPerIdea = 4

func (s *Service) collectIdeaRows(ctx context.Context, owner string, run session) (map[string][]int64, error) {
	found := make(map[string][]int64)
	for _, sel := range run.Selected {
		if !slices.Contains(run.WorkspaceIdeas, sel.Key) {
			continue
		}
		if _, ok := s.current(ctx, owner, sel); !ok {
			continue
		}
		rows, err := s.db.QueryContext(ctx, `SELECT f.rowid, f.path, `+ideaCategory+ideaFrom+` ORDER BY f.modified DESC, f.path`, owner, sel.Proof, run.ID, sel.Contents, finished)
		if err != nil {
			return nil, err
		}
		counts := map[string]int{}
		for rows.Next() {
			var row int64
			var path, category string
			if err := rows.Scan(&row, &path, &category); err != nil {
				_ = rows.Close()
				return nil, err
			}
			id, _, need := ideaFor(path, category)
			if need > 0 && counts[id] < witnessesPerIdea {
				found[sel.Key] = append(found[sel.Key], row)
				counts[id]++
			}
		}
		if err := rows.Close(); err != nil {
			return nil, err
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	return found, ctx.Err()
}

// A row number is only a hint. Re-read the exact, current version and
// category, and verify the file hasn't been replaced, excluded or forgotten.
func (s *Service) ideaWitness(ctx context.Context, owner, run string, f Folder, root filesearch.AwayRoot, row int64) (ideaSource, bool, error) {
	src := ideaSource{row: row}
	err := s.db.QueryRowContext(ctx, `SELECT f.version, `+ideaCategory+ideaFrom+` AND f.rowid=?`, owner, f.Proof, run, f.Contents, finished, row).Scan(&src.version, &src.category)
	if errors.Is(err, sql.ErrNoRows) {
		return src, false, nil
	}
	if err != nil {
		return src, false, err
	}
	if err := json.Unmarshal([]byte(src.version), &src.file); err != nil {
		return src, false, err
	}
	return src, root.Current(ctx, src.file), nil
}

func (s *Service) workspaceIdeas(ctx context.Context, owner string, live session, folders []Folder) ([]WorkspaceIdea, error) {
	var ideas []WorkspaceIdea
	shown := map[string]bool{}
	type support struct {
		folder  Folder
		sources []ideaSource
	}
	var evidence []support
	for _, f := range folders {
		if f.Problem != "" || f.Earlier || f.Progress == nil || f.visit != live.ID || !slices.Contains(live.WorkspaceIdeas, f.Key) {
			continue
		}
		root, ok := s.current(ctx, owner, f.Selection)
		if !ok {
			continue
		}
		// One folder must establish an interest by itself.
		proofs := map[string][]ideaSource{}
		for _, row := range live.IdeaRows[f.Key] {
			src, ok, err := s.ideaWitness(ctx, owner, live.ID, f, root, row)
			if err != nil {
				return nil, err
			}
			if !ok {
				continue
			}
			id, why, n := ideaFor(src.file.Path, src.category)
			if n == 0 || shown[id] {
				continue
			}
			proofs[id] = append(proofs[id], src)
			if len(proofs[id]) == n {
				shown[id] = true
				ideas = append(ideas, WorkspaceIdea{Interest: id, Evidence: why, Folder: f.Key})
				evidence = append(evidence, support{f, proofs[id]})
			}
		}
	}
	// Recheck all witnesses after visiting the last folder. A later folder
	// lookup can race a manager change or a withdrawal in an earlier one.
	for _, proof := range evidence {
		root, ok := s.current(ctx, owner, proof.folder.Selection)
		if !ok {
			return nil, nil
		}
		for _, src := range proof.sources {
			now, ok, err := s.ideaWitness(ctx, owner, live.ID, proof.folder, root, src.row)
			if err != nil || !ok || now.version != src.version || now.category != src.category {
				return nil, err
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
