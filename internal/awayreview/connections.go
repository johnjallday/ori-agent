package awayreview

import (
	"context"
	"path/filepath"
	"slices"
	"strings"
)

// The report receives a projection, never a Finding, a relative path or a
// passage. Only the owner's separate workspace inspection can show those.
type ConnectionSource struct {
	Key      string `json:"key"`
	Category string `json:"category,omitempty"`
	Filename string `json:"filename,omitempty"`

	workspace string
	member    string
	grant     string
	row       int64
}

type Connection struct {
	Reference string             `json:"reference"`
	Sources   []ConnectionSource `json:"sources"`
}

// Join the selected visit to its still-current observation. An old visit
// cannot acquire newly discovered files, even when paths or row IDs repeat.
// Close each batch before any more access checks on the single DB connection.
func (s *Service) referenceBatch(ctx context.Context, owner, review string, p participant, after int64) ([]record, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+recordColumns+` FROM away_files f
	 WHERE owner=? AND scope=? AND run=? AND contents=1 AND rowid>? AND result<>''
	 AND CASE WHEN json_valid(result) THEN json_extract(result,'$.understanding.reference') END IS NOT NULL
	 AND EXISTS (SELECT 1 FROM away_seen v WHERE v.owner=f.owner AND v.scope=f.scope AND v.run=?
	 AND v.path=f.path AND v.contents=1 AND v.priority>=?)
	 ORDER BY rowid LIMIT ?`, owner, p.folder.Proof, p.latest, after, review, finished, candidateBatch)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var batch []record
	for rows.Next() {
		var r record
		if err := r.scan(rows); err != nil {
			return nil, err
		}
		batch = append(batch, r)
	}
	return batch, rows.Err()
}

func (s *Service) connectedSources(ctx context.Context, owner, review, recipient string, p participant, fields SharedFields, groups map[string][]ConnectionSource) error {
	f := p.folder
	root, ok := s.current(ctx, owner, f.Selection)
	if !ok {
		return nil
	}
	var after int64
	for {
		batch, err := s.referenceBatch(ctx, owner, review, p, after)
		if err != nil {
			return err
		}
		for _, r := range batch {
			after = r.row
			d := r.finding
			code := d.Understanding.CitedReference()
			if code == "" || (d.Status != "readable" && d.Status != "partial") || !root.Current(ctx, r.file) {
				continue
			}
			item := ConnectionSource{Key: f.Key, workspace: f.Workspace, grant: p.grant, row: r.row,
				member: digest(recipient, f.Proof, r.version, code, d.Understanding.Sources["reference"])}
			if fields.Filename {
				item.Filename = filepath.Base(r.file.Path)
			}
			if fields.Category {
				d.Path = r.file.Path
				if err := s.decisions(ctx, owner, f.Proof, r.version, &d); err != nil {
					return err
				}
				item.Category = d.Category
				if correction := d.Corrections["category"]; correction != "" {
					item.Category = correction
				}
			}
			groups[code] = append(groups[code], item)
		}
		if len(batch) < candidateBatch {
			return nil
		}
	}
}

func (s *Service) connect(ctx context.Context, owner, review, recipient string, participants []participant, grants map[string]SharedFields) ([]Connection, error) {
	groups := map[string][]ConnectionSource{}
	for _, p := range participants {
		fields, approved := grants[p.folder.Key]
		if !approved || p.grant == "" || !p.folder.Contents {
			continue
		}
		if err := s.connectedSources(ctx, owner, review, recipient, p, fields, groups); err != nil {
			return nil, err
		}
	}
	var cards []Connection
	for code, sources := range groups {
		if !slices.ContainsFunc(sources, func(other ConnectionSource) bool { return other.workspace != sources[0].workspace }) {
			continue
		}
		slices.SortFunc(sources, func(a, b ConnectionSource) int { return strings.Compare(a.member, b.member) })
		cards = append(cards, Connection{Reference: code, Sources: sources})
	}
	slices.SortFunc(cards, func(a, b Connection) int { return strings.Compare(a.Reference, b.Reference) })
	return cards, nil
}
