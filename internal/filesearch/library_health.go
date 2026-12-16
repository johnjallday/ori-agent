package filesearch

import (
	"cmp"
	"context"
	"regexp"
	"slices"
	"strings"
	"time"
)

// Missing means absent from a completed, authorized listing. Never infer
// deletion or infer moves from two copies containing the same bytes.
func compareLibrary(before, after libraryIndex) []string {
	if before.Checked == 0 {
		return nil
	}
	var changes []string
	byID := map[string]libraryFile{}
	byPath := map[string]libraryFile{}
	for _, d := range before.Files {
		byID[d.ID] = d
		byPath[d.Path] = d
	}
	seen := make(map[string]bool)
	paths := make(map[string]bool)
	for _, d := range after.Files {
		seen[d.ID] = true
		paths[d.Path] = true
		if old, ok := byID[d.ID]; ok {
			if old.Path != d.Path {
				changes = append(changes, "Moved · "+old.Path+" → "+d.Path)
			}
			if old.Version != d.Version || old.Modified != d.Modified {
				changes = append(changes, "Changed · "+d.Path)
			}
		} else if _, replaced := byPath[d.Path]; replaced {
			changes = append(changes, "Changed · new copy at "+d.Path)
		} else if !before.Partial {
			changes = append(changes, "New · "+d.Path)
		}
	}
	if !after.Partial {
		for _, old := range before.Files {
			if !seen[old.ID] && !paths[old.Path] {
				changes = append(changes, "Missing from this check · "+old.Path)
			}
		}
	}
	return changes
}

type LibraryDeadline struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Date  string `json:"date"`
	LibraryHit
}

var datedLine = regexp.MustCompile(`(?i)\b(due|deadline|renewal|renews|expires)(?:\s+on)?\s*:?\s*(\d{4}-\d{2}-\d{2})\b`)

func deadlines(source string, d libraryFile) []LibraryDeadline {
	var out []LibraryDeadline
	seen := map[string]bool{}
	for _, p := range d.Text {
		for _, m := range datedLine.FindAllStringSubmatch(p.Text, 8) {
			if _, err := time.Parse("2006-01-02", m[2]); err != nil {
				continue
			}
			kind := strings.ToLower(m[1])
			key := digest(strings.Join([]string{d.ID, d.Version, kind, m[2]}, "\x00"))
			if seen[key] {
				continue
			}
			seen[key] = true
			title := "Review " + kind + " date · " + m[2]
			out = append(out, LibraryDeadline{key, title, m[2], LibraryHit{source, d.LibraryDocument, p}})
			if len(out) >= 8 {
				return out
			}
		}
	}
	return out
}

func (s *Service) confirmDeadline(ctx context.Context, owner string, r LibraryRequest) (LibraryResult, error) {
	var out LibraryResult
	if r.HQ == "" || s.LibraryHQ == nil || s.LibraryHQ(ctx, owner) != r.HQ || s.LibraryTicket == nil {
		return out, ErrUnavailable
	}
	s.mu.Lock()
	_, doc, err := s.libraryDocumentLocked(ctx, owner, r)
	s.mu.Unlock()
	if err != nil {
		return out, err
	}
	for _, d := range deadlines(r.Source, doc) {
		if d.ID != r.Decision {
			continue
		}
		receipt, err := s.LibraryTicket(ctx, owner, r.HQ, d)
		if err != nil || receipt == "" {
			return out, ErrUnavailable
		}
		out.Ticket = receipt
		return out, nil
	}
	return out, ErrChoice
}

// LibraryOverview contains only display facts from already approved sources.
// Like the notice board, verify each indexed version without reading contents.
type LibraryOverview struct {
	FolderShelf *FolderShelf `json:"folder_shelf,omitempty"`
	Filenames   bool         `json:"filenames"`
	Content     bool         `json:"content"`
	Partial     bool         `json:"partial"`
	Unavailable bool         `json:"unavailable"`
	Recent      []string     `json:"recent,omitempty"`
	Collections []string     `json:"collections,omitempty"`
	Dates       []string     `json:"dates,omitempty"`
}

func (s *Service) libraryBoard(ctx context.Context, owner string, r LibraryRequest) (LibraryResult, error) {
	var out LibraryResult
	type recent struct {
		path     string
		modified int64
	}
	var docs []recent
	if r.Action == "overview" {
		out.Overview = &LibraryOverview{}
	} else if s.LibraryHQ != nil {
		out.HQ = s.LibraryHQ(ctx, owner)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ss, err := s.librarySourcesLocked(ctx, owner)
	if err != nil {
		return LibraryResult{}, err
	}
	copies := map[string]string{}
	live := map[string]bool{}
	for _, v := range ss {
		f, idx, err := s.libraryFolderLocked(ctx, v)
		if err != nil {
			return LibraryResult{}, err
		}
		if view := out.Overview; view != nil {
			if v.State == "unavailable" {
				view.Partial = true
				if v.Workspace != nil && v.Workspace.ID == r.Workspace {
					view.Unavailable = true
				}
				continue
			}
			view.Filenames = true
			view.Content = view.Content || f.Epoch != ""
			view.Partial = view.Partial || f.Indexing || f.Partial
		}
		if f.Epoch == "" {
			continue
		}
		if v.State == "unavailable" || idx.Partial || idx.Checked == 0 || f.Indexing {
			out.Health = append(out.Health, v.Label+" · incomplete check")
		}
		if v.State == "unavailable" {
			continue
		}
		if out.Overview == nil {
			out.Folders = append(out.Folders, f)
		}
		for _, d := range idx.Files {
			if excludedPath(d.Path, f.Exclude) {
				continue
			}
			path := v.Label + " / " + d.Path
			_, _, err := libraryRead(v, d, false)
			if view := out.Overview; view != nil {
				view.Partial = view.Partial || err != nil || d.Status != "readable"
			}
			if err != nil {
				out.Health = append(out.Health, "Changed or unavailable · "+path)
				continue
			}
			live[d.ID] = true
			if d.Version != "" && len(out.Deadlines) < 100 {
				out.Deadlines = append(out.Deadlines, deadlines(v.ID, d)...)
			}
			if out.Overview != nil {
				docs = append(docs, recent{path, d.Modified})
				continue
			}
			if d.Status != "readable" {
				out.Health = append(out.Health, d.Status+" · "+path)
			}
			if d.Version == "" {
				continue
			}
			if previous, ok := copies[d.Version]; ok {
				out.Health = append(out.Health, "Possible duplicate · "+path+" and "+previous)
			} else {
				copies[d.Version] = path
			}
			if d.Modified > 0 && time.Since(time.Unix(0, d.Modified)) > 365*24*time.Hour {
				out.Health = append(out.Health, "Archive candidate · unchanged for over a year · "+path)
			}
		}
	}
	views, err := s.savedViews(ctx, owner)
	if err != nil {
		return LibraryResult{}, err
	}
	if view := out.Overview; view != nil {
		slices.SortStableFunc(docs, func(a, b recent) int { return cmp.Compare(b.modified, a.modified) })
		for _, doc := range docs[:min(3, len(docs))] {
			view.Recent = append(view.Recent, doc.path)
		}
		for _, collection := range views {
			if collection.Library == r.Workspace && slices.ContainsFunc(collection.Members, func(id string) bool { return live[id] }) {
				view.Collections = append(view.Collections, collection.Title)
				if len(view.Collections) == 3 {
					break
				}
			}
		}
		return out, nil
	}
	for _, v := range views {
		for _, member := range v.Members {
			if !live[member] {
				out.Health = append(out.Health, "Broken reference · "+v.Title)
				break
			}
		}
	}
	return out, nil
}
