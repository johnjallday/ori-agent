package workspaceapp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"slices"
)

// This is intentionally a smaller language than a local Design. No arbitrary
// prose, expressions, aliases, defaults, account selectors or site names are
// portable. Reject unfamiliar labels instead of trying to redact a transcript.
type blueprint struct {
	Version int    `json:"version"`
	Role    string `json:"role"`
	Design  Design `json:"design"`
}
type Requirements struct {
	Frequency string   `json:"frequency,omitempty"`
	Columns   []string `json:"statement_columns,omitempty"`
}

var errPackage = errors.New("cannot separate this design safely. Use only standard labels and reviewed, unbound steps")
var portableLabels = []string{"Items", "Books", "Borrowed books", "Library loans", "Loans", "Credit cards", "Cards", "Credit card statements", "Statements", "Accounts", "Plants", "Projects", "Name", "Title", "Author", "Lent out", "Due date", "Related", "Notes", "Returned", "Reviewed", "Account", "Period", "Balance", "Minimum", "Amount", "Price", "Date", "Count", "Completed", "Status", "Category"}

func (d Design) portable(ctx context.Context, available bool) error {
	if d.Component != nil || len(d.Related) > 0 || d.Transactions || d.Analysis || !slices.Contains(portableLabels, d.Collection) || d.validate(nil) != nil {
		return errPackage
	}
	for _, f := range d.Fields {
		if !slices.Contains(portableLabels, f.Name) {
			return errPackage
		}
	}
	if _, e := d.test(ctx, available); e != nil {
		return errPackage
	}
	return nil
}

func (d Design) validRequirements() bool {
	if !slices.Contains([]string{"", "daily", "monthly"}, d.Requires.Frequency) {
		return false
	}
	if len(d.Requires.Columns) > 0 {
		if !d.Statements || len(d.Requires.Columns) < 5 || len(d.Requires.Columns) > len(columns) {
			return false
		}
		// Ordered subset only. No room for hidden strings in step instructions.
		var canonical []string
		for i, k := range columns {
			if i < 5 || slices.Contains(d.Requires.Columns, k) {
				canonical = append(canonical, k)
			}
		}
		if !slices.Equal(canonical, d.Requires.Columns) {
			return false
		}
	}
	return true
}
func (s State) pack(ctx context.Context, available bool) ([]byte, error) {
	if s.Active == nil {
		return nil, errPackage
	}
	d := *s.Active
	if s.Routine != nil {
		d.Requires.Frequency = "daily"
		if s.Routine.Monthly {
			d.Requires.Frequency = "monthly"
		}
	}
	for _, p := range s.Sources {
		if p.Phase != "saved" {
			continue
		}
		if len(d.Requires.Columns) > 0 && !slices.Equal(d.Requires.Columns, p.Select) {
			return nil, errPackage
		}
		d.Requires.Columns = p.Select
	}
	if e := d.portable(ctx, available); e != nil {
		return nil, e
	}
	return json.Marshal(blueprint{1, "local-designer", d})
}
func unpack(ctx context.Context, data []byte, available bool) (Design, error) {
	var b blueprint
	if len(data) > 16384 || json.Unmarshal(data, &b) != nil || b.Version != 1 || b.Role != "local-designer" || b.Design.portable(ctx, available) != nil {
		return Design{}, errPackage
	}
	// Only admit canonical packages from this version. Re-encoding rejects
	// duplicate keys, unknown fields, trailing data and noncanonical tokens.
	canonical, e := json.Marshal(b)
	var compact bytes.Buffer
	if e != nil || json.Compact(&compact, data) != nil || !bytes.Equal(canonical, compact.Bytes()) {
		return Design{}, errPackage
	}
	return b.Design, nil
}
