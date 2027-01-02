package homecategories

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/folderpath"
)

const (
	MaxPicks       = 12
	maxLookFolders = 500
	maxEntries     = folderdigest.DefaultMaxEntries
	maxDepth       = folderdigest.DefaultMaxDepth
)

// Location is held by the host. A path alone never identifies a selection.
type Location struct {
	Path string `json:"path"`
	ID   string `json:"id"`
}

type Boundary struct {
	Home      string
	Scope     string
	Category  string
	CheckGit  bool
	Protected []string
	Excluded  []Location
}

func (b Boundary) location(path string) Location {
	return Location{path, folderID(b.Scope, directoryid.Generation(path))}
}

func (b Boundary) excluded(loc Location) bool {
	for _, skip := range b.Excluded {
		// Be conservative about case-only replacements even on volumes
		// where the host cannot determine case sensitivity.
		if skip.ID == loc.ID || strings.EqualFold(skip.Path, loc.Path) || folderpath.IsAncestor(skip.Path, loc.Path) {
			return true
		}
	}
	return false
}

func (b Boundary) allowed(path string) bool {
	if !folderpath.IsAncestor(b.Home, path) || filepath.Clean(path) != path {
		return false
	}
	for _, guard := range b.Protected {
		if guard != b.Home && folderpath.RootsOverlap(path, guard) {
			return false
		}
	}
	return true
}

// Open each component relative to the previous pinned directory. No recursive
// listing, symlink resolution or permission to inspect siblings is implied.
func (b Boundary) open(loc Location) (*os.Root, error) {
	rel, err := filepath.Rel(b.Home, loc.Path)
	if err != nil || !filepath.IsLocal(rel) || loc.ID == "" || b.excluded(loc) || (rel != "." && !b.allowed(loc.Path)) {
		return nil, fs.ErrPermission
	}
	homeInfo, err := os.Lstat(b.Home)
	if err != nil || !homeInfo.IsDir() || folderdigest.IsCloudEntry(homeInfo) {
		return nil, fs.ErrPermission
	}
	root, err := os.OpenRoot(b.Home) // #nosec G304 G703 -- host-resolved Home, verified below
	if err != nil {
		return nil, err
	}
	if got, err := root.Stat("."); err != nil || !os.SameFile(got, homeInfo) {
		_ = root.Close()
		return nil, fs.ErrPermission
	}
	path := b.Home
	for _, part := range strings.Split(rel, string(filepath.Separator)) {
		if part == "." {
			continue
		}
		path = filepath.Join(path, part)
		if len(b.Excluded) > 0 && b.excluded(b.location(path)) {
			_ = root.Close()
			return nil, fs.ErrPermission
		}
		next, err := childRoot(root, part)
		_ = root.Close()
		if err != nil {
			return nil, err
		}
		root = next
	}
	info, err := root.Stat(".")
	current, statErr := os.Lstat(loc.Path)
	if err != nil || statErr != nil || !os.SameFile(current, info) || b.location(loc.Path) != loc {
		_ = root.Close()
		return nil, fs.ErrPermission
	}
	return root, nil
}

func childRoot(parent *os.Root, name string) (*os.Root, error) {
	if folderdigest.IsSkippedTree(name) {
		return nil, fs.ErrPermission
	}
	return pinnedChild(parent, name)
}

func pinnedChild(parent *os.Root, name string) (*os.Root, error) {
	before, err := parent.Lstat(name)
	if err != nil || !before.IsDir() || folderdigest.IsCloudEntry(before) {
		return nil, fs.ErrPermission
	}
	outer, err := parent.Stat(".")
	if err != nil || device(outer) != device(before) {
		return nil, fs.ErrPermission
	}
	next, err := parent.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	if info, err := next.Stat("."); err != nil || !os.SameFile(info, before) {
		_ = next.Close()
		return nil, fs.ErrPermission
	}
	return next, nil
}

func device(info os.FileInfo) string {
	dev, _, _ := strings.Cut(directoryid.Witness(info), ":")
	return dev
}

func listing(root *os.Root, limit int) ([]os.DirEntry, bool, error) {
	file, err := root.Open(".")
	if err != nil {
		return nil, false, err
	}
	defer func() { _ = file.Close() }()
	entries, err := file.ReadDir(limit + 1)
	if errors.Is(err, io.EOF) {
		err = nil
	}
	more := len(entries) > limit
	entries = entries[:min(limit, len(entries))]
	slices.SortFunc(entries, func(a, b os.DirEntry) int { return strings.Compare(a.Name(), b.Name()) })
	return entries, more, err
}

// Browse lists immediate directory choices only. The zero location means
// Home, which is a picker starting point and can never be selected.
func (b Boundary) Browse(ctx context.Context, loc Location) ([]Location, bool, error) {
	if loc == (Location{}) {
		loc = b.location(b.Home)
	}
	dir, err := b.open(loc)
	if err != nil {
		return nil, false, err
	}
	defer func() { _ = dir.Close() }()
	entries, more, err := listing(dir, maxEntries)
	if err != nil {
		return nil, false, err
	}
	choices := []Location{}
	for _, e := range entries {
		if err := ctx.Err(); err != nil {
			return nil, false, err
		}
		path := filepath.Join(loc.Path, e.Name())
		if !e.IsDir() || folderdigest.IsSkippedTree(e.Name()) || !b.allowed(path) {
			continue
		}
		info, err := dir.Lstat(e.Name())
		if err != nil || !info.IsDir() || folderdigest.IsCloudEntry(info) {
			continue
		}
		if len(choices) >= maxLookFolders {
			more = true
			break
		}
		child := b.location(path)
		if child.ID != "" {
			choices = append(choices, child)
		}
	}
	if b.location(loc.Path) != loc {
		return nil, false, ErrChanged
	}
	return choices, more, nil
}

type Finding struct {
	Recording bool     `json:"recording,omitempty"`
	Reasons   []string `json:"reasons,omitempty"`
	Git       string   `json:"git,omitempty"`
	Main      string   `json:"main,omitempty"`
	Location
	Files   int `json:"files"`
	Folders int `json:"folders"`
}

type Look struct {
	Stamps   map[string]int64     `json:",omitempty"`
	Reviewed int                  `json:"reviewed"`
	Proofs   map[string]linkProof `json:",omitempty"`
	Roots    []Location           `json:"roots"`
	Rows     []Finding            `json:"rows"`
	Gaps     []string             `json:"gaps,omitempty"`
	Omitted  int                  `json:"omitted,omitempty"`
}

func (l *Look) gap(path, reason string) {
	l.Omitted++
	if len(l.Gaps) < 20 {
		l.Gaps = append(l.Gaps, reason+" · "+path)
	}
}

type walk struct {
	check   func() error
	stopped error
	Boundary
	Look
	shared     *sharedListings
	depthLimit int
	remaining  int
	deadline   time.Time
}

func (b Boundary) Inspect(ctx context.Context, roots []Location) (Look, error) {
	if len(roots) == 0 || len(roots) > MaxPicks {
		return Look{}, ErrEdit
	}
	for i, r := range roots {
		if r.ID == "" || !b.allowed(r.Path) {
			return Look{}, ErrEdit
		}
		for _, other := range roots[:i] {
			if r.ID == other.ID || folderpath.RootsOverlap(r.Path, other.Path) {
				return Look{}, ErrEdit
			}
		}
	}
	w := walk{Boundary: b, depthLimit: maxDepth, Look: Look{Roots: roots, Rows: []Finding{}}, remaining: maxEntries, deadline: time.Now().Add(folderdigest.SurveyLimit)}
	for _, r := range roots {
		w.visit(ctx, r, 0, nil)
	}
	if b.CheckGit && categoryKind(b.Category) == "software" {
		w.checkGit(ctx)
	}
	if err := ctx.Err(); err != nil {
		return Look{}, err
	}
	return w.Look, nil
}

func (w *walk) active() bool {
	if w.check != nil && w.stopped == nil {
		w.stopped = w.check()
	}
	return w.stopped == nil
}

func (w *walk) visit(ctx context.Context, loc Location, depth int, parentFormats map[string]bool) {
	if ctx.Err() != nil || !w.active() {
		return
	}
	if w.remaining == 0 || len(w.Rows) >= maxLookFolders || time.Now().After(w.deadline) {
		w.gap(loc.Path, "Review limit")
		return
	}
	dir, err := w.open(loc)
	if err != nil {
		w.gap(loc.Path, "Inaccessible or changed")
		return
	}
	defer func() { _ = dir.Close() }()
	// Any First Look may be reopened from a goal or an Assistant review.
	// A stable folder identity alone cannot vouch for a previous listing.
	info, err := dir.Stat(".")
	if err != nil {
		w.gap(loc.Path, "Folder changed")
		return
	}
	if w.Stamps == nil {
		w.Stamps = map[string]int64{}
	}
	w.Stamps[loc.ID] = info.ModTime().UnixNano()
	entries, more, err := w.shared.read(ctx, loc, dir, w.remaining, w.Stamps[loc.ID])
	if ctx.Err() != nil || !w.active() {
		return
	}
	if err != nil {
		w.gap(loc.Path, "Couldn’t list folder")
		return
	}
	w.remaining -= len(entries)
	if more {
		w.gap(loc.Path, "Entry limit")
	}
	row := Finding{Location: loc}
	rule, known := rules(w.Category)
	evidence := evidence{rule: rule, general: !known, types: map[string]int{}}
	var children []Location
	for index, entry := range entries {
		if ctx.Err() != nil || (index > 0 && index%64 == 0 && !w.active()) {
			return
		}
		if time.Now().After(w.deadline) {
			w.gap(loc.Path, "Time limit")
			break
		}
		name := entry.Name()
		if entry.Type()&os.ModeSymlink != 0 {
			w.gap(loc.Path, "Link skipped")
			continue
		}
		if strings.HasSuffix(name, ".icloud") {
			w.gap(loc.Path, "Cloud item skipped")
			continue
		}
		if strings.HasPrefix(name, ".") && name != ".git" {
			continue
		}
		info, err := dir.Lstat(name)
		if err != nil || info.Mode()&os.ModeSymlink != 0 {
			w.gap(loc.Path, "Unavailable item")
			continue
		}
		if folderdigest.IsCloudEntry(info) {
			w.gap(loc.Path, "Cloud item skipped")
			continue
		}
		if name == ".git" && (info.Mode().IsRegular() || info.IsDir()) {
			evidence.observe(&row, name, info.IsDir())
			continue
		}
		if info.Mode().IsRegular() {
			evidence.observe(&row, name, false)
			row.Files++
			continue
		}
		if !info.IsDir() {
			continue
		}
		path := filepath.Join(loc.Path, name)
		child := w.location(path)
		if w.excluded(child) {
			if w.shared == nil {
				w.gap(loc.Path, "Excluded folder")
			}
			continue
		}
		if folderdigest.IsProjectBundle(name) {
			evidence.observe(&row, name, true)
			row.Files++
			continue
		}
		if folderdigest.IsSkippedTree(name) || !w.allowed(path) {
			w.gap(loc.Path, "Protected or skipped folder")
			continue
		}
		evidence.observe(&row, name, true)
		row.Folders++
		if depth >= w.depthLimit {
			w.gap(path, "Depth limit")
			continue
		}
		children = append(children, child)
	}
	if w.location(loc.Path) != loc {
		w.gap(loc.Path, "Folder changed")
		return
	}
	if depth > 0 && folderdigest.IsBackupFolder(filepath.Base(loc.Path), evidence.formats, parentFormats) {
		w.gap(filepath.Dir(loc.Path), "Project backup skipped")
		return
	}
	evidence.explain(&row)
	w.Rows = append(w.Rows, row)
	for _, child := range children {
		if ctx.Err() != nil || w.stopped != nil {
			return
		}
		w.visit(ctx, child, depth+1, evidence.formats)
	}
}
