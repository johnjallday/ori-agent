package filesearch

import (
	"context"
	"fmt"
	"regexp"
	"time"

	"github.com/johnjallday/ori-agent/internal/fileparser"
)

// AwayFile contains only a relative path and the complete file version.
// These witnesses never go to the browser or an agent.
type AwayFile struct {
	Path, Witness, Chain          string
	Modified, Changed, Downloaded int64
}

func (a AwayRoot) source() Source { return Source{root: a.Path, witness: a.Witness} }

type awayWalk struct {
	current     func() bool
	unavailable int
}

func (a AwayRoot) Inventory(ctx context.Context, current func() bool, publish func([]AwayFile) error) (int, error) {
	walk := &awayWalk{current: current}
	err := walkAway(ctx, a.source(), a.Exclude, walk, func(batch []entry) error {
		files := make([]AwayFile, 0, len(batch))
		if !current() {
			return ErrLink
		}
		for _, e := range batch {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			f := AwayFile{Path: e.relative, Witness: e.witness, Chain: e.chain, Modified: e.modified, Downloaded: e.downloaded}
			// A failed pin leaves Changed zero, so it can be counted but
			// never read, reused or named in a report.
			_, f.Changed, _ = libraryReadContext(ctx, a.source(), f.document(), false)
			files = append(files, f)
		}
		return publish(files)
	})
	return walk.unavailable, err
}

func (f AwayFile) document() libraryFile {
	return libraryFile{LibraryDocument: LibraryDocument{Path: f.Path}, Witness: f.Witness, Chain: f.Chain, Modified: f.Modified, Changed: f.Changed}
}

func (a AwayRoot) Current(ctx context.Context, f AwayFile) bool {
	if f.Changed == 0 || excludedPath(f.Path, a.Exclude) {
		return false
	}
	_, _, err := libraryReadContext(ctx, a.source(), f.document(), false)
	return err == nil
}

type Observation struct {
	Checked  string   `json:"checked,omitempty"`
	Status   string   `json:"status"`
	Category string   `json:"category,omitempty"`
	Edition  string   `json:"edition,omitempty"`
	Dates    []string `json:"dates,omitempty"`
}

// No dates inferred from a name, mtime, an unlabelled number or another
// document. Retain the explicit label and date, not the surrounding text.
var awayDate = regexp.MustCompile(`(?i)\b(?:due|deadline|expiry|expiration|renewal|renews|expires)(?:\s+date)?(?:\s+on)?\s*:?\s*(\d{4}-\d{2}-\d{2})\b`)

func (a AwayRoot) Observe(ctx context.Context, f AwayFile, key string, contents bool) Observation {
	skipped := Observation{Status: "skipped"}
	if !a.Current(ctx, f) {
		return skipped
	}
	d := f.document()
	o := Observation{Status: "metadata"}
	if contents && fileparser.SupportsLibraryFile(f.Path) {
		o.Status = "unreadable"
		if data, _, err := libraryReadContext(ctx, a.source(), d, true); err == nil {
			read := fileparser.ReadLibraryFile(ctx, f.Path, data)
			o.Status = read.Status
			d.Text = read.Passages
		}
		if !a.Current(ctx, f) {
			return skipped
		}
	} else if contents {
		o.Status = "unsupported"
	}
	o.Category, o.Edition, _ = describeLibraryFile(d, "")
	if key != "documents" {
		o.Category = ""
		return o
	}
	seen := map[string]bool{}
	for _, p := range d.Text {
		for _, m := range awayDate.FindAllStringSubmatch(p.Text, 8) {
			if _, err := time.Parse("2006-01-02", m[1]); err != nil || seen[m[0]] {
				continue
			}
			seen[m[0]] = true
			where := fmt.Sprintf("passage %d", p.Number)
			if p.Page != 0 {
				where = fmt.Sprintf("page %d", p.Page)
			}
			if p.OCR {
				where += " · OCR"
			}
			o.Dates = append(o.Dates, m[0]+" · "+where)
			if len(o.Dates) == 8 {
				return o
			}
		}
	}
	return o
}
