package awayreview

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

// A reference selects an immutable edit, not permission to read a folder.
type ScanRef struct {
	ID      string `json:"id"`
	Version string `json:"version"`
}

// Keep this separate from Request and Selection. Even the one-time intention
// is just a placeholder: no remembered path, scope proof, depth or recipient.
type Definition struct {
	ScanRef
	Name     string   `json:"name"`
	Question string   `json:"question"`
	Criteria Criteria `json:"criteria"`
	Folders  []string `json:"folders"`
}

func validLabel(text string, limit int) bool {
	return text != "" && strings.TrimSpace(text) == text && utf8.RuneCountInString(text) <= limit && strings.IndexFunc(text, unicode.IsControl) < 0
}

func (d Definition) valid() bool {
	if !validLabel(d.Name, 80) || !validLabel(d.Question, 300) || !d.Criteria.valid() || len(d.Folders) == 0 || len(d.Folders) > len(keys) {
		return false
	}
	for i, key := range d.Folders {
		if key == chosenKey {
			return len(d.Folders) == 1
		}
		if !slices.Contains(keys, key) || slices.Contains(d.Folders[:i], key) {
			return false
		}
	}
	return true
}

func (s *Service) changeDefinition(ctx context.Context, owner string, r Request) error {
	if ref := r.SavedScan; ref != nil {
		return changedOne(s.db.ExecContext(ctx, `DELETE FROM away_saved_scans WHERE owner=? AND id=? AND version=?`, owner, ref.ID, ref.Version))
	}
	d := *r.Definition
	if !d.valid() || (d.ID == "") != (d.Version == "") {
		return ErrChanged
	}
	previous := d.Version
	d.Version = uuid.NewString()
	if previous == "" {
		d.ID = uuid.NewString()
	}
	data, err := json.Marshal(d)
	if err != nil {
		return err
	}
	if previous == "" {
		_, err = s.db.ExecContext(ctx, `INSERT INTO away_saved_scans(owner,id,version,definition) VALUES(?,?,?,?)`, owner, d.ID, d.Version, string(data))
		return err
	}
	return changedOne(s.db.ExecContext(ctx, `UPDATE away_saved_scans SET version=?,definition=? WHERE owner=? AND id=? AND version=?`, d.Version, string(data), owner, d.ID, previous))
}

func (s *Service) savedScans(ctx context.Context, owner string) ([]Definition, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT definition FROM away_saved_scans WHERE owner=? ORDER BY rowid DESC`, owner)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var list []Definition
	for rows.Next() {
		var raw string
		var d Definition
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		if json.Unmarshal([]byte(raw), &d) != nil || !d.valid() {
			return nil, ErrChanged
		}
		list = append(list, d)
	}
	return list, rows.Err()
}
