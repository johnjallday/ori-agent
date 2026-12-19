package awayreview

import (
	"context"
	"fmt"
	"strings"
)

const putDecision = `INSERT INTO away_decisions(owner,scope,contents,path,peer,field,value) VALUES(?,?,?,?,?,?,?)
	ON CONFLICT(owner,scope,contents,path,peer,field) DO UPDATE SET value=excluded.value`

type FileEdit struct {
	Preference *Preference `json:"preference,omitempty"`
	Action     string      `json:"action"`
	Field      string      `json:"field,omitempty"`
	Value      string      `json:"value,omitempty"`
	Peer       *FileRef    `json:"peer,omitempty"`
}

// A partial read can later recover more dates. Never attach a correction
// to a different date just because it occupies the same position.
func (d Finding) fields() map[string]string {
	fields := map[string]string{}
	if d.Category != "" {
		fields["category"] = "category"
	}
	if d.Edition != "" {
		fields["edition"] = "edition"
	}
	if d.Understanding != nil && d.Understanding.Summary != "" {
		fields["summary"] = "summary"
	}
	for i, date := range d.Dates {
		fields[fmt.Sprintf("date:%d", i)] = "date:" + date
	}
	return fields
}

func (s *Service) decisions(ctx context.Context, owner, proof, version string, d *Finding) error {
	// A rejection can only narrow results. Apply it to both depths for the
	// same pair of versions, without ever importing a deeper correction.
	rows, err := s.db.QueryContext(ctx, `SELECT a.version,b.version,d.field,d.value FROM away_decisions d
		JOIN away_files a ON a.owner=d.owner AND a.scope=d.scope AND a.path=d.path AND a.contents=d.contents
		JOIN away_files b ON b.owner=d.owner AND b.scope=d.scope AND b.path=d.peer AND b.contents=d.contents
		WHERE d.owner=? AND d.scope=? AND (d.contents=? OR d.field IN ('reject','followup')) AND (d.path=? OR d.peer=?)`,
		owner, proof, d.Contents, d.Path, d.Path)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	d.Corrections = map[string]string{}
	d.rejected = map[string]bool{}
	d.disposition = map[string]string{}
	fields := d.fields()
	for rows.Next() {
		var a, b, field, value string
		if err := rows.Scan(&a, &b, &field, &value); err != nil {
			return err
		}
		if field == "reject" || field == "followup" {
			if b == version {
				a, b = b, a
			}
			if a == version {
				if field == "reject" {
					d.rejected[b] = true
				} else {
					d.disposition[b] = value
				}
			}
			continue
		}
		for id, key := range fields {
			if field == key {
				d.Corrections[id] = value
			}
		}
	}
	return rows.Err()
}

// Called under Service.mu with no active reader and only after re-projecting
// both the source and its candidates. No browser-supplied paths or evidence.
func (s *Service) edit(ctx context.Context, owner string, f Folder, r record, d Finding, edit FileEdit) error {
	switch edit.Action {
	case "learn", "stop-learning", "revise", "forget-preference":
		return s.editLearning(ctx, owner, f, d, edit)
	}
	if edit.Preference != nil && (edit.Action != "correct" || edit.Field != "category") {
		return ErrChanged
	}
	path, peer := d.Path, d.Path
	field := d.fields()[edit.Field]
	value := strings.TrimSpace(edit.Value)
	switch edit.Action {
	case "dismiss-finding", "keep-both":
		return s.resolveDecision(ctx, owner, f, r, d, edit)
	case "forget":
		if edit.Peer != nil || edit.Field != "" || edit.Value != "" {
			return ErrChanged
		}
		// The serialized version binds the physical root and full chain.
		// Include historical scope proofs (e.g. different exclusions) so
		// restoring an old configuration cannot resurrect a forgotten file.
		res, err := s.db.ExecContext(ctx, `DELETE FROM away_files WHERE owner=? AND path=? AND version=?`, owner, path, r.version)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil || n == 0 {
			return ErrChanged
		}
		return nil
	case "reject":
		if edit.Peer == nil || edit.Field != "" || edit.Value != "" {
			return ErrChanged
		}
		for _, m := range d.Matches {
			if m.Ref == *edit.Peer {
				peer = m.Path
				break
			}
		}
		if peer == path {
			return ErrChanged
		}
		field = "reject"
	case "clear":
		if field == "" || edit.Peer != nil || edit.Value != "" || d.Corrections[edit.Field] == "" {
			return ErrChanged
		}
		_, err := s.db.ExecContext(ctx, `DELETE FROM away_decisions WHERE owner=? AND scope=? AND contents=? AND path=? AND peer=? AND field=?`, owner, f.Proof, d.Contents, path, path, field)
		return err
	case "correct":
		if field == "" || edit.Peer != nil || !validDecision(value) {
			return ErrChanged
		}
		if edit.Preference != nil {
			return s.savePreference(ctx, owner, f, d, value, *edit.Preference)
		}
	default:
		return ErrChanged
	}
	_, err := s.db.ExecContext(ctx, putDecision, owner, f.Proof, d.Contents, path, peer, field, value)
	return err
}
