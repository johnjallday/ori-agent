package filesearch

import (
	"context"

	"github.com/johnjallday/ori-agent/internal/fileparser"
)

// AwayFile contains only a relative path and the complete file version.
// These witnesses never go to the browser or an agent.
type AwayFile struct {
	Path, Witness, Chain          string
	Modified, Changed, Downloaded int64
}

// ObjectID identifies the physical file across edits. It is never sufficient
// for access or inspection: Current still requires the full version.
func (f AwayFile) ObjectID() string { return fileIdentity(f.Witness) }

func (a AwayRoot) source() Source { return Source{root: a.Path, witness: a.Witness} }

type awayWalk struct {
	// Optional Documents scope is checked before metadata lookup and recursion.
	include     func(string) bool
	enter       func(string, string) bool
	current     func() bool
	unavailable int
}

func (a AwayRoot) Inventory(ctx context.Context, current func() bool, publish func([]AwayFile) error) (int, error) {
	return a.inventory(ctx, &awayWalk{current: current}, publish)
}

func (a AwayRoot) inventory(ctx context.Context, walk *awayWalk, publish func([]AwayFile) error) (int, error) {
	err := walkAway(ctx, a.source(), a.Exclude, walk, func(batch []entry) error {
		files := make([]AwayFile, 0, len(batch))
		if !walk.current() {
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
	Checked        string         `json:"checked,omitempty"`
	Status         string         `json:"status"`
	Category       string         `json:"category,omitempty"`
	CategorySource string         `json:"category_source,omitempty"`
	Understanding  *Understanding `json:"understanding,omitempty"`
	Edition        string         `json:"edition,omitempty"`
	Dates          []string       `json:"dates,omitempty"`
}

func (a AwayRoot) Observe(ctx context.Context, f AwayFile, contents bool) Observation {
	o, _ := a.ObserveWithPassages(ctx, f, contents)
	return o
}

// ObserveWithPassages allows a confirmed question to examine the same
// bounded read before it is discarded. Never return text from a stale pin.
func (a AwayRoot) ObserveWithPassages(ctx context.Context, f AwayFile, contents bool) (Observation, []fileparser.Passage) {
	skipped := Observation{Status: "skipped"}
	if !a.Current(ctx, f) {
		return skipped, nil
	}
	d := f.document()
	o := Observation{Status: "metadata"}
	var read fileparser.Reading
	if contents && fileparser.SupportsLibraryFile(f.Path) {
		o.Status = "unreadable"
		if data, _, err := libraryReadContext(ctx, a.source(), d, true); err == nil {
			read = fileparser.ReadLibraryFile(ctx, f.Path, data)
			o.Status = read.Status
		}
		if !a.Current(ctx, f) {
			return skipped, nil
		}
	} else if contents {
		o.Status = "unsupported"
	}
	_, o.Edition, _ = describeLibraryFile(d, "")
	o.understand(f.Path, read)
	return o, read.Passages
}
