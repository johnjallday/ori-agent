package sessionhttp

import (
	"context"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/folderpath"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"golang.org/x/text/unicode/norm"
)

// Rebuild a bounded, deterministic prefix on each continuation and approval.
// The page holds a proof, never a cursor, a file identity or a path. Stop
// before extending a prefix that no longer matches the owner's local view.
const maxLookPages = 64

type lookEntry struct {
	ID       int    `json:"id,omitempty"`
	Title    string `json:"title"`
	Kind     string `json:"kind"`
	Parent   int    `json:"parent,omitempty"` // one-based position, never a path
	Modified string `json:"modified,omitempty"`
	Marker   string `json:"marker,omitempty"`
	Status   string `json:"status,omitempty"`
}

type lookFile struct {
	Root, RootID, Relative string
	Version                workspace.SourceVersion
}

type lookResult struct {
	Introductions []int       `json:"introductions,omitempty"`
	Folders       []lookBrief `json:"folders,omitempty"`
	Labels        []lookEntry `json:"labels"`
	Skipped       int         `json:"skipped"`
	Unavailable   int         `json:"unavailable"`
	Pages         int         `json:"pages"`
	More          bool        `json:"more"`
	Partial       bool        `json:"partial"`
	Inspection    string      `json:"inspection"`
	sources       []lookFile
}

type lookFolder struct {
	position, depth int
	source          lookFile
	cursor          workspace.DirectoryCursor
	incomplete      bool
}

type lookScan struct {
	lookResult
	pending   []lookFolder
	raw       int
	blocked   map[string]bool
	linked    map[string]bool
	omitNames map[string]bool
	guards    folderpath.RootGuards
}

func foldedLookName(name string) string { return strings.ToLower(norm.NFC.String(name)) }

func (c lookCatalog) scan(rows []groupLabel, req lookRequest, guards folderpath.RootGuards) *lookScan {
	s := &lookScan{blocked: map[string]bool{}, linked: map[string]bool{}, omitNames: map[string]bool{}, guards: guards}
	for _, name := range req.Exclude {
		s.omitNames[foldedLookName(name)] = true
	}
	// Never rediscover an unchecked or capability-owned link through a selected parent.
	for _, path := range c.protected {
		s.blocked[foldedLookName(filepath.Clean(path))] = true
	}
	for key, ref := range c.folders {
		path := foldedLookName(filepath.Clean(ref.Path))
		s.linked[path] = true
		if !slices.Contains(req.Selection, key) {
			s.blocked[path] = true
		}
	}
	for _, row := range rows {
		entry := lookEntry{Title: row.Title, Kind: row.Kind}
		source := lookFile{}
		if ref, ok := c.folders[row.Key]; ok {
			source.Root = ref.Path
			entry.Status = "Pending"
			s.pending = append(s.pending, lookFolder{position: len(s.Labels), source: source})
		}
		s.Labels = append(s.Labels, entry)
		s.sources = append(s.sources, source)
	}
	return s
}

func (s *lookScan) blockedRoot(root string) bool {
	// A direct link into another workspace bypasses the checks performed
	// while descending from a parent. Protect both sides of each boundary.
	protected := append([]string{s.guards.WorkspaceRoot}, s.guards.ExtraForbidden...)
	for _, guard := range protected {
		if folderpath.RootsOverlap(root, guard) || folderpath.RootsOverlap(root, folderpath.CleanGuard(guard)) {
			return true
		}
	}
	// A link directly to a child of an ignored directory must not bypass
	// the same exclusions as a walk from its parent. Stop at HOME itself.
	for path := root; path != s.guards.HomeDir && filepath.Dir(path) != path; path = filepath.Dir(path) {
		name := filepath.Base(path)
		if s.blocked[foldedLookName(path)] || s.omitNames[foldedLookName(name)] || workspace.BaseReviewExcluded(name, true) {
			return true
		}
	}
	return false
}

func (s *lookScan) readPage(folder lookFolder) {
	source := folder.source
	entry := &s.Labels[folder.position]
	if folder.depth == 0 && folder.cursor.Offset == 0 {
		if s.blockedRoot(source.Root) {
			entry.Status = "Skipped"
			s.Skipped++
			return
		}
		if id := directoryid.At(source.Root); id != "" {
			checked, err := folderpath.Check(source.Root, s.guards)
			if err == nil && checked.Path == source.Root {
				source.RootID = id
				source.Version.Identity = id
			}
		}
	}
	omit := func(name string) bool {
		// A selected child link gets its own row. Never include it a
		// second time below a parent that could outlive its removal.
		path := foldedLookName(filepath.Join(source.Root, source.Relative, name))
		return s.omitNames[foldedLookName(name)] || s.blocked[path] || s.linked[path]
	}
	page, cursor, err := workspace.ListBaseReviewPage(source.Root, source.Relative, source.RootID, source.Version.Identity, folder.cursor, omit)
	if err != nil {
		entry.Status = "Unavailable"
		s.Unavailable++
		s.Partial = true
		return
	}
	count := cursor.Offset - folder.cursor.Offset
	s.raw += count
	s.Skipped += count - len(page.Entries)
	folder.incomplete = folder.incomplete || page.Incomplete
	if folder.incomplete {
		s.Partial = true
	}
	source.Version = cursor.Version
	s.sources[folder.position] = source
	entry.Modified = lookDate(cursor.Version)
	entry.Status = "Inspected"
	if page.Truncated || folder.incomplete {
		entry.Status = "Partial"
	}
	if page.Truncated {
		folder.cursor = cursor
		folder.source = source
		s.pending = append(s.pending, folder)
	}
	for _, item := range page.Entries {
		if item.Version.Identity == "" {
			kind := "File"
			if item.Kind == "folder" {
				kind = "Folder"
			}
			s.Labels = append(s.Labels, lookEntry{Title: item.Name, Kind: kind, Parent: folder.position + 1, Status: "Unavailable"})
			s.sources = append(s.sources, lookFile{})
			s.Unavailable++
			s.Partial = true
			continue
		}
		if item.Version.Placeholder || item.Kind == "file" && item.Version.Links != 1 {
			s.Skipped++
			continue
		}
		child := lookEntry{Title: item.Name, Parent: folder.position + 1, Kind: "File", Modified: lookDate(item.Version)}
		next := lookFile{source.Root, source.RootID, item.RelativePath, item.Version}
		if item.Kind == "folder" {
			child.Kind = "Folder"
			child.Status = "Pending"
			if folder.depth+1 >= workspace.DirectoryListMaxDepth {
				child.Status = "Depth limit"
				s.Partial = true
			} else {
				s.pending = append(s.pending, lookFolder{position: len(s.Labels), depth: folder.depth + 1, source: next})
			}
		}
		if marker, ok := folderdigest.MatchMarker(item.Name, item.Kind == "folder"); ok {
			child.Marker = marker.Label
		}
		s.Labels = append(s.Labels, child)
		s.sources = append(s.sources, next)
	}
}

func lookDate(v workspace.SourceVersion) string {
	return time.Unix(0, v.Modified).UTC().Format(time.DateOnly)
}

func (s *lookScan) more() bool {
	return len(s.pending) > 0 && s.Pages < maxLookPages && s.raw < folderdigest.DefaultMaxEntries
}

func (s *lookScan) run(ctx context.Context, limit int) error {
	for s.Pages < limit && s.more() {
		if err := ctx.Err(); err != nil {
			return err
		}
		folder := s.pending[0]
		s.pending = s.pending[1:]
		s.readPage(folder)
		s.Pages++
	}
	return ctx.Err()
}

func (s *lookScan) stamp(req lookRequest) string {
	content := baseProof("inspection", s.Labels, s.sources, s.Skipped, s.Unavailable, s.raw, s.Partial)
	return content + "." + baseProof("look-scope", req.Snapshot, req.Selection, req.Exclude, s.Pages, content)
}

func (s *lookScan) replay(ctx context.Context, req lookRequest) error {
	// Authenticate the requested scope before opening even the first
	// directory. A changed exclusion must not widen a stale continuation.
	content, scope, ok := strings.Cut(req.Inspection, ".")
	if !ok || content == "" || scope != baseProof("look-scope", req.Snapshot, req.Selection, req.Exclude, req.Pages, content) {
		return workspace.ErrSourceChanged
	}
	if err := s.run(ctx, req.Pages); err != nil {
		return err
	}
	if s.Pages != req.Pages || s.stamp(req) != req.Inspection {
		return workspace.ErrSourceChanged
	}
	return nil
}

func (h *Handler) inspectBase(ctx context.Context, c lookCatalog, req lookRequest, advance bool) (*lookResult, error) {
	rows := c.selected(req)
	if len(rows) == 0 || !guideLabels(req.Exclude, 20, 255) || req.Pages < 0 || req.Pages > maxLookPages {
		return nil, workspace.ErrSourceChanged
	}
	for _, name := range req.Exclude {
		if strings.ContainsAny(name, "/\\") || strings.TrimSpace(name) != name {
			return nil, workspace.ErrSourceExcluded
		}
	}
	ctx, cancel := context.WithTimeout(ctx, folderdigest.DefaultBudget)
	defer cancel()
	scan := c.scan(rows, req, h.everydayGuards())
	if req.Inspection != "" {
		if err := scan.replay(ctx, req); err != nil {
			return nil, err
		}
	} else if req.Pages != 0 || !advance {
		return nil, workspace.ErrSourceChanged
	}
	if advance {
		// One initial page, then up to four more per subsequent batch.
		limit := 1
		if req.Inspection != "" {
			limit = req.Pages + 4
		}
		if err := scan.run(ctx, limit); err != nil {
			return nil, err
		}
	}
	scan.Inspection = scan.stamp(req)
	scan.More = scan.more()
	scan.Partial = scan.Partial || len(scan.pending) > 0
	return &scan.lookResult, nil
}
