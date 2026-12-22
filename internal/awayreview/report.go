package awayreview

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/filesearch"
)

const pageSize = 8

type Finding struct {
	filesearch.Observation
	rejected    map[string]bool
	disposition map[string]string
	version     string
	run         string
	Analyzed    bool              `json:"analyzed,omitempty"`
	Advice      *Advice           `json:"advice,omitempty"`
	Ref         *FileRef          `json:"ref,omitempty"`
	Path        string            `json:"path,omitempty"`
	Modified    string            `json:"modified,omitempty"`
	Arrival     string            `json:"arrival,omitempty"`
	Related     string            `json:"related,omitempty"`
	RelatedKind string            `json:"related_kind,omitempty"`
	Matches     []Match           `json:"matches,omitempty"`
	Corrections map[string]string `json:"corrections,omitempty"`
	Contents    bool              `json:"contents,omitempty"`
	Reused      bool              `json:"reused,omitempty"`
	Change      string            `json:"change,omitempty"`
	Decisions   []Decision        `json:"decisions,omitempty"`
}

type record struct {
	target  int64 // explicit peer lookup, before the ordinary match limit
	visit   string
	row     int64
	version string
	file    filesearch.AwayFile
	run     string
	finding Finding
}

const recordColumns = `rowid,version,run,result,contents,reused`

func (r *record) scan(row interface{ Scan(...any) error }) error {
	var raw string
	if err := row.Scan(&r.row, &r.version, &r.run, &raw, &r.finding.Contents, &r.finding.Reused); err != nil {
		return err
	}
	if err := json.Unmarshal([]byte(r.version), &r.file); err != nil {
		return err
	}
	return json.Unmarshal([]byte(raw), &r.finding.Observation)
}

func (s *Service) records(ctx context.Context, owner, id, proof, visit string, offset int, saved bool) ([]record, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+recordColumns+` FROM away_files f
	 WHERE owner=? AND scope=? AND run=? AND (priority>=? OR (? AND result<>''))
	 AND (?='' OR EXISTS(SELECT 1 FROM away_seen v WHERE v.owner=f.owner AND v.scope=f.scope AND v.run=? AND v.path=f.path AND v.contents=f.contents AND v.priority>=?))
	 ORDER BY modified DESC,path,contents DESC LIMIT ? OFFSET ?`, owner, proof, id, finished, saved, visit, visit, finished, pageSize+1, offset)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var list []record
	for rows.Next() {
		var r record
		if err = r.scan(rows); err != nil {
			return nil, err
		}
		list = append(list, r)
	}
	return list, rows.Err()
}

func (s *Service) project(ctx context.Context, owner string, run session, f *Folder, offset int) error {
	root, ok := s.current(ctx, owner, f.Selection)
	if !ok {
		f.Problem = revoked
		return nil
	}
	// A paused retry can still hold an older partial result. Preserve
	// earlier visits without crediting that observation to the retry.
	saved := (f.visit != "" && f.visit != run.ID) || (run.State == "" && f.visit == "")
	list, err := s.records(ctx, owner, run.ID, f.Proof, f.visit, offset, saved)
	if err != nil {
		return err
	}
	f.Offset = offset
	if len(list) > pageSize {
		f.Next = offset + pageSize
		list = list[:pageSize]
	}
	for _, r := range list {
		r.visit = f.visit
		d, err := s.describe(ctx, owner, f.Selection, root, r)
		if err != nil {
			return err
		}
		if d.Ref == nil {
			if r.finding.Status != "skipped" && f.Progress != nil {
				f.Progress.Stale++
			}
			f.Findings = append(f.Findings, Finding{Observation: filesearch.Observation{Status: "skipped"}})
			continue
		}
		// Show where to inspect the result, never the AI output or a passage.
		if f.visit == "" || f.visit == run.ID {
			d.Analyzed = s.suggestion(ctx, owner, run, f.Selection, r, d) != nil
		}
		if f.visit != "" {
			err := s.db.QueryRowContext(ctx, `SELECT reused,change FROM away_seen WHERE owner=? AND scope=? AND run=? AND path=? AND contents=?`, owner, f.Proof, f.visit, d.Path, d.Contents).Scan(&d.Reused, &d.Change)
			if err != nil {
				return err
			}
		}
		// A list or report isn't a request for text excerpts.
		d.Understanding = nil
		d.Matches = nil
		delete(d.Corrections, "summary")
		f.Findings = append(f.Findings, d)
	}
	if _, ok = s.current(ctx, owner, f.Selection); !ok {
		f.Problem = revoked
	}
	return nil
}

func (s *Service) describe(ctx context.Context, owner string, sel Selection, root filesearch.AwayRoot, r record) (Finding, error) {
	d := r.finding
	if d.Status == "skipped" || !root.Current(ctx, r.file) {
		return Finding{}, nil
	}
	ref := r.ref(sel.Proof)
	d.Ref = &ref
	d.Path = r.file.Path
	if d.Category == "" {
		if ext := strings.TrimPrefix(filepath.Ext(d.Path), "."); ext != "" {
			d.Category, d.CategorySource = strings.ToUpper(ext)+" file", "filename"
		}
	}
	d.Modified = time.Unix(0, r.file.Modified).Format(time.RFC3339)
	if sel.Key == "downloads" && r.file.Downloaded > 0 {
		d.Arrival = time.Unix(0, r.file.Downloaded).Format(time.RFC3339)
	}
	if err := s.decisions(ctx, owner, sel.Proof, r.version, &d); err != nil {
		return Finding{}, err
	}
	d.version, d.run = r.version, r.run
	var err error
	d.Matches, err = s.matches(ctx, owner, sel, root, r, d.rejected)
	if len(d.Matches) != 0 {
		d.Related = d.Matches[0].Path
		d.RelatedKind = d.Matches[0].Kind
	}
	return d, err
}

func (s *Service) folder(ctx context.Context, owner string, run session, sel Selection, records bool, offset int) (Folder, error) {
	id := run.ID
	if sel.Key == chosenKey {
		f := Folder{Selection: sel}
		err := coverage(ctx, s.db, owner, id, &f)
		f.Proof = ""
		return f, err
	}
	f := s.offer(ctx, owner, sel.Key)
	if id != "" {
		if f.Proof != sel.Proof {
			f.Problem = revoked
		} else if err := coverage(ctx, s.db, owner, id, &f); err != nil {
			return Folder{}, err
		}
		f.Contents, f.Share = sel.Contents, sel.Share
	} else if records && f.Problem == "" {
		var err error
		run, err = s.latest(ctx, owner, run, &f)
		if err != nil {
			return Folder{}, err
		}
	}
	if f.Problem == "" && (records || f.Progress != nil) {
		if err := s.project(ctx, owner, run, &f, offset); err != nil {
			return Folder{}, err
		}
	}
	if f.Problem != "" {
		return Folder{Problem: f.Problem, Selection: Selection{Key: sel.Key}}, nil
	}
	return f, nil
}
