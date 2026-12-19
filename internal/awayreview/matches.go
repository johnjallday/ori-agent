package awayreview

import (
	"context"
	"fmt"

	"github.com/johnjallday/ori-agent/internal/fileparser"
	"github.com/johnjallday/ori-agent/internal/filesearch"
)

type Match struct {
	version string
	Ref     FileRef `json:"ref"`
	Path    string  `json:"path"`
	Kind    string  `json:"kind"`
	Reason  string  `json:"reason"`
}

const candidateBatch = 16

// Close the cursor before checking files. Continue after unavailable and
// rejected peers without holding the single DB connection or a whole family.
func (s *Service) candidates(ctx context.Context, owner, proof string, r record, stem string, reference bool, after int64) ([]record, error) {
	const base = `SELECT ` + recordColumns + ` FROM away_files WHERE owner=? AND scope=? AND run=? AND contents=? AND path<>? AND result<>'' AND rowid>? AND (?=0 OR rowid=?)
	 AND (?='' OR EXISTS(SELECT 1 FROM away_seen v WHERE v.owner=away_files.owner AND v.scope=away_files.scope AND v.run=? AND v.path=away_files.path AND v.contents=away_files.contents AND (v.priority>=? OR v.run=away_files.run))) AND `
	query := base + `family=? ORDER BY rowid LIMIT ?`
	if reference {
		query = base + `contents=1 AND CASE WHEN json_valid(result) THEN json_extract(result,'$.understanding.reference') END=? ORDER BY rowid LIMIT ?`
	}
	rows, err := s.db.QueryContext(ctx, query, owner, proof, r.run, r.finding.Contents, r.file.Path, after, r.target, r.target, r.visit, r.visit, finished, stem, candidateBatch)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var peers []record
	for rows.Next() {
		var peer record
		if err := peer.scan(rows); err != nil {
			return nil, err
		}
		peers = append(peers, peer)
	}
	return peers, rows.Err()
}

func citation(p fileparser.Passage) string {
	where := fmt.Sprintf("passage %d", p.Number)
	if p.Page > 0 {
		where = fmt.Sprintf("page %d", p.Page)
	}
	if p.OCR {
		where += " · OCR"
	}
	return fmt.Sprintf("“%s” (%s)", p.Text, where)
}

func (s *Service) matches(ctx context.Context, owner string, sel Selection, root filesearch.AwayRoot, r record, rejected map[string]bool) ([]Match, error) {
	var matches []Match
	seen := map[string]bool{}
	stem := family(sel.Key, r.file.Path)
	u := r.finding.Understanding
	code := ""
	if r.finding.Contents && u != nil {
		code = u.Reference
	}
	for i, clue := range []string{code, stem} {
		if clue == "" {
			continue
		}
		byCode := i == 0
		var after int64
		for {
			peers, err := s.candidates(ctx, owner, sel.Proof, r, clue, byCode, after)
			if err != nil {
				return nil, err
			}
			for _, peer := range peers {
				if seen[peer.file.Path] || rejected[peer.version] || peer.finding.Status == "skipped" || !root.Current(ctx, peer.file) {
					continue
				}
				m := Match{version: peer.version, Ref: peer.ref(sel.Proof), Path: peer.file.Path, Kind: "Possible version"}
				if byCode {
					other := peer.finding.Understanding
					if other == nil || other.Reference != code {
						continue
					}
					m.Kind = "Possibly related document"
					m.Reason = "Shared reference in the text: here " + citation(u.Sources["reference"]) + "; there " + citation(other.Sources["reference"]) + "."
				} else {
					switch sel.Key {
					case "desktop":
						m.Kind = "Working group or export"
						if stem == "screenshots" {
							m.Kind = "Screenshot group"
						}
					case "downloads":
						m.Kind = "Possible copy or version"
					}
					m.Reason = fmt.Sprintf("Filename clue: both names group under “%s”. Names don’t establish identical contents or version order.", stem)
				}
				seen[m.Path] = true
				matches = append(matches, m)
				if len(matches) == 4 {
					return matches, nil
				}
			}
			if len(peers) < candidateBatch {
				break
			}
			after = peers[len(peers)-1].row
		}
	}
	return matches, nil
}
