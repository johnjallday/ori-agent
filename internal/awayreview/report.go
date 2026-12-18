package awayreview

import (
	"context"
	"encoding/json"
	"time"

	"github.com/johnjallday/ori-agent/internal/filesearch"
)

const pageSize = 8

type Finding struct {
	filesearch.Observation
	Path     string `json:"path,omitempty"`
	Modified string `json:"modified,omitempty"`
	Arrival  string `json:"arrival,omitempty"`
	Related  string `json:"related,omitempty"`
	Contents bool   `json:"contents,omitempty"`
	Reused   bool   `json:"reused,omitempty"`
}

// A relationship needs a second, still current file in the same folder and
// review. Never reveal an old name from a changed, excluded or missing file.
func (s *Service) related(ctx context.Context, owner, proof, id string, root filesearch.AwayRoot, key, path string) (string, error) {
	stem := family(key, path)
	if stem == "" {
		return "", nil
	}
	rows, err := s.db.QueryContext(ctx, `SELECT version FROM away_files WHERE owner=? AND scope=? AND run=? AND family=? AND path<>? AND priority>=?`, owner, proof, id, stem, path, finished)
	if err != nil {
		return "", err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var raw string
		var peer filesearch.AwayFile
		if err = rows.Scan(&raw); err != nil {
			return "", err
		}
		if err = json.Unmarshal([]byte(raw), &peer); err != nil {
			return "", err
		}
		if root.Current(ctx, peer) {
			return peer.Path, nil
		}
	}
	return "", rows.Err()
}

type record struct {
	file    filesearch.AwayFile
	run     string
	finding Finding
}

// With no run ID this is a deliberate visit to saved local records after
// dismissal, not permission to enrich a shallower session from history.
func (s *Service) records(ctx context.Context, owner, id, proof string, offset int) ([]record, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT version,run,result,contents,reused FROM away_files
	 WHERE owner=? AND scope=? AND ((run=? AND priority>=?) OR (?='' AND result<>''))
	 ORDER BY modified DESC,path,contents DESC LIMIT ? OFFSET ?`, owner, proof, id, finished, id, pageSize+1, offset)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var list []record
	for rows.Next() {
		var version, raw string
		var r record
		if err = rows.Scan(&version, &r.run, &raw, &r.finding.Contents, &r.finding.Reused); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(version), &r.file); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(raw), &r.finding.Observation); err != nil {
			return nil, err
		}
		list = append(list, r)
	}
	return list, rows.Err()
}

func (s *Service) project(ctx context.Context, owner, id string, f *Folder, offset int) error {
	root, ok := s.current(ctx, owner, f.Selection)
	if !ok {
		f.Problem = revoked
		return nil
	}
	list, err := s.records(ctx, owner, id, f.Proof, offset)
	if err != nil {
		return err
	}
	f.Offset = offset
	if len(list) > pageSize {
		f.Next = offset + pageSize
		list = list[:pageSize]
	}
	for _, r := range list {
		d := r.finding
		if d.Status == "skipped" || !root.Current(ctx, r.file) {
			if d.Status != "skipped" && f.Progress != nil {
				f.Progress.Stale++
			}
			f.Findings = append(f.Findings, Finding{Observation: filesearch.Observation{Status: "skipped"}})
			continue
		}
		d.Path = r.file.Path
		d.Modified = time.Unix(0, r.file.Modified).Format(time.RFC3339)
		if f.Key == "downloads" && r.file.Downloaded > 0 {
			d.Arrival = time.Unix(0, r.file.Downloaded).Format(time.RFC3339)
		}
		d.Related, err = s.related(ctx, owner, f.Proof, r.run, root, f.Key, d.Path)
		if err != nil {
			return err
		}
		f.Findings = append(f.Findings, d)
	}
	if _, ok = s.current(ctx, owner, f.Selection); !ok {
		f.Problem = revoked
	}
	return nil
}

func (s *Service) folder(ctx context.Context, owner, id string, sel Selection, records bool, offset int) (Folder, error) {
	f := s.offer(ctx, owner, sel.Key)
	if id != "" {
		if f.Proof != sel.Proof {
			f.Problem = revoked
		} else if err := s.coverage(ctx, owner, id, &f); err != nil {
			return Folder{}, err
		}
		f.Contents = sel.Contents
	}
	if f.Problem == "" && (records || f.Progress != nil) {
		if err := s.project(ctx, owner, id, &f, offset); err != nil {
			return Folder{}, err
		}
	}
	if f.Problem != "" {
		return Folder{Problem: f.Problem, Selection: Selection{Key: sel.Key}}, nil
	}
	return f, nil
}
