package workspaceapp

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"
)

// A bounded history belongs to the record, not to a connection. Disconnecting
// does not erase provenance. Neither the filename nor the input rows are needed.
type sourceEvent struct {
	Source   string    `json:"source"`
	When     time.Time `json:"when"`
	Coverage string    `json:"coverage"`
	Partial  bool      `json:"partial,omitempty"`
	Conflict bool      `json:"conflict,omitempty"`
}

func (r *Record) acquired(event sourceEvent) {
	event.When = time.Now().UTC()
	r.History = append([]sourceEvent{event}, r.History[:min(len(r.History), 7)]...)
}

func (f *fileRequest) event() sourceEvent {
	return sourceEvent{Source: f.Origin.Format, Coverage: fmt.Sprintf("%s · %d selected", f.Origin.Coverage, len(f.Rows)), Partial: f.Origin.Partial || len(f.Rows) < f.Origin.Count || f.Origin.Format == "CSV"}
}

func sourceKey(v any) string {
	b, _ := json.Marshal(v)
	digest := sha256.Sum256(b)
	return hex.EncodeToString(digest[:])
}

// A stable export ID names a row only inside this collection and parent.
// Without one, only an exact row is repeatable. Never guess from a book or
// project name; multiple same-name sessions are normal.
func (s *State) reconcileRows(c command) ([]string, error) {
	fields, err := s.fileFields(c.Collection)
	if err != nil {
		return nil, err
	}
	changes := make([]string, 0, len(c.File.Rows))
	seen := map[string]bool{}
	for i, row := range c.File.Rows {
		v := maps.Clone(row)
		ref := strings.TrimSpace(v["Source ID"])
		if len(ref) > 128 {
			return nil, errMapping
		}
		if !slices.ContainsFunc(fields, func(f Field) bool { return f.Name == "Source ID" }) {
			delete(v, "Source ID")
		}
		for _, f := range fields {
			if f.Kind == "link" && v[f.Name] != "" {
				return nil, errMapping
			}
		}
		// Validate through the same typed path as manual entry, before matching.
		tmp := State{Active: &Design{Fields: fields}}
		if err := tmp.put("", v); err != nil {
			return nil, fmt.Errorf("selected row %d: %w", i+1, err)
		}
		candidate := tmp.Records[0]
		candidate.Parent, candidate.Source = c.Parent, c.File.Origin.Format
		key := sourceKey(candidate.Values)
		if ref != "" {
			key = sourceKey(ref)
		}
		if seen[key] {
			return nil, errors.New("repeated row or source ID in this selection. Select one, or supply distinct IDs")
		}
		seen[key] = true
		candidate.ImportKey = key
		rows := s.Records
		if c.Collection != "" {
			if !slices.ContainsFunc(s.Records, func(r Record) bool { return r.ID == c.Parent }) {
				return nil, errRelation
			}
			rows = s.Children[c.Collection]
		}
		at := -1
		for j, r := range rows {
			if r.Parent != c.Parent {
				continue
			}
			if r.ImportKey == key || r.ImportKey == "" && maps.Equal(r.Values, candidate.Values) {
				if at != -1 {
					return nil, errors.New("ambiguous existing rows. Review their IDs first")
				}
				at = j
			}
		}
		event := c.File.event()
		label := fmt.Sprintf("Row %d · %s", i+1, candidate.Values[fields[0].Name])
		if at < 0 {
			if len(rows) >= 500 {
				return nil, errors.New("this collection is full")
			}
			candidate.acquired(event)
			rows = append(rows, candidate)
			changes = append(changes, "Add · "+label)
		} else {
			old := &rows[at]
			old.ImportKey = key
			var delta []string
			for _, f := range fields {
				before, after := old.Values[f.Name], candidate.Values[f.Name]
				if before == after || after == "" {
					continue
				}
				// A browser observation must not overwrite a file-backed loan
				// just because both collections use the same short loan ID.
				if old.Corrected || old.Source == "Manual" || candidate.Source == browserSource && old.Source != browserSource {
					event.Conflict = true
					delta = append(delta, fmt.Sprintf("%s: keep %s instead of %s", f.Name, before, after))
					continue
				}
				delta = append(delta, fmt.Sprintf("%s: %s → %s", f.Name, before, after))
				old.Values[f.Name] = after
				old.Updated = candidate.Updated
			}
			old.acquired(event)
			if len(delta) == 0 {
				changes = append(changes, "Already saved · "+label)
			} else {
				changes = append(changes, "Review · "+label+" · "+strings.Join(delta, " · "))
			}
		}
		if c.Collection == "" {
			s.Records = rows
		} else {
			if s.Children == nil {
				s.Children = map[string][]Record{}
			}
			s.Children[c.Collection] = rows
		}
	}
	return changes, nil
}
