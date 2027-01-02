package server

import (
	"context"
	"path/filepath"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/homecategories"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type ideaProject struct {
	Name       string         `json:"name"`
	Categories []string       `json:"categories"`
	Path       string         `json:"path"`
	Marker     string         `json:"marker"`
	Linked     int            `json:"linked,omitempty"`
	Target     *projectTarget `json:"target,omitempty"`
	source     homecategories.Project
}

type projectTarget struct {
	Workspace string `json:"workspace,omitempty"`
	Name      string `json:"name,omitempty"`
	Slug      string `json:"slug,omitempty"`
	Blocked   bool   `json:"blocked,omitempty"`
	identity  string
}

func (s *Server) projectIdeas(ctx context.Context, scope string, d *homecategories.Document, view *ideaShelf) bool {
	if len(d.Looks) == 0 {
		return false
	}
	b, err := s.Handlers.Session.CategoryLookBoundary(scope)
	if err != nil {
		for name := range d.Looks {
			view.Partial = append(view.Partial, name)
		}
		return false
	}
	write := false
	first := len(view.Ideas)
	seen := make(map[string]*ideaProject)
	for _, name := range d.Review.Categories {
		b.Category = name
		rows, uncertain, partial, changed := d.SoftwareProjects(ctx, b)
		write = write || changed
		if partial {
			view.Partial = append(view.Partial, name)
		}
		if len(uncertain) > 0 {
			if view.Unverified == nil {
				view.Unverified = make(map[string][]string)
			}
			view.Unverified[name] = uncertain
		}
		for _, p := range rows {
			item := seen[p.Folder.ID]
			if item == nil {
				item = &ideaProject{Name: filepath.Base(p.Folder.Path), Path: p.Folder.Path, Marker: p.Marker.Label, source: p}
				seen[p.Folder.ID] = item
				view.Ideas = append(view.Ideas, localIdea{Category: name, Kind: "project", Project: item})
			}
			item.Categories = append(item.Categories, name)
			item.source.Restricted = item.source.Restricted || p.Restricted
			for _, link := range p.Linked {
				if !slices.Contains(item.source.Linked, link) {
					item.source.Linked = append(item.source.Linked, link)
				}
			}
			item.Linked = len(item.source.Linked)
		}
	}
	for index := first; index < len(view.Ideas); index++ {
		idea := &view.Ideas[index]
		idea.ID = idea.projectID(scope, *d)
	}
	return write
}

// The actionable ID includes the actual disclosure and its supporting looks.
// A new marker or a changed checkout must get a fresh review.
func (i localIdea) projectID(scope string, d homecategories.Document) string {
	p := i.Project
	keys := []string{scope, "project", p.source.Folder.ID, p.Path, p.source.Marker.Name}
	for _, name := range p.Categories {
		keys = append(keys, name, d.Looks[name].Epoch)
	}
	for _, link := range p.source.Linked {
		keys = append(keys, link.ID, link.Path)
	}
	return digestOf(keys)
}

// An existing workspace may point at any verified checkout, even when
// renamed. Resolve again on use. Never silently downgrade a failed visit to
// an offer to create another workspace.
func (s *Server) projectTarget(b personalassistant.KnowledgeBinding, p homecategories.Project) projectTarget {
	blocked := projectTarget{Blocked: true}
	if s.workspaceFileStore == nil {
		return blocked
	}
	boundary, err := s.Handlers.Session.CategoryLookBoundary(homecategories.Scope(b.UserID, b.HQWorkspaceID, b.AssistantID))
	if err != nil {
		return blocked
	}
	files := s.workspaceFileStore.CachedWorkspaces()
	var target projectTarget
	for _, dir := range append([]homecategories.Location{p.Folder}, p.Linked...) {
		info, err := boundary.CurrentInfo(dir)
		if err != nil || !info.IsDir() {
			return blocked
		}
		identity, err := projectlibrary.DirectoryIdentity(info)
		if err != nil {
			return blocked
		}
		if dir == p.Folder {
			target.identity = identity
		}
		for _, ws := range files {
			if ws == nil || ws.ID == b.HQWorkspaceID || ws.Kind == "group" || !folderWorkspaceOwnedBy(ws, b.UserID) || ws.GetStatus() == workspace.StatusTrashed {
				continue
			}
			meta, _ := ws.SharedData["folder_import"].(map[string]any)
			match := ws.Shape() == workspace.ShapeImported && meta["path"] == dir.Path
			for _, ref := range ws.DirectoryReferences {
				if ref.Purpose != "" || ref.AttachedFileStamp != "" || (ref.WorkspaceID != "" && ref.WorkspaceID != ws.ID) || !sameCanonicalDirectory(ref.Path, dir.Path) {
					continue
				}
				link, err := workspace.GetSoftwareProjectBinding(ws.SharedData)
				if err != nil || (link != nil && link.DirectoryID == ref.ID && link.DirectoryIdentity != identity) {
					return blocked
				}
				match = true
			}
			if !match {
				continue
			}
			if ws.GetStatus() != workspace.StatusActive || ws.ID == "" || strings.TrimSpace(ws.FolderSlug) == "" || (target.Workspace != "" && target.Workspace != ws.ID) {
				return blocked
			}
			target.Workspace, target.Name, target.Slug = ws.ID, ws.Name, ws.FolderSlug
		}
	}
	if target.Workspace == "" && p.Restricted {
		return blocked
	}
	return target
}

func (s *Server) reviewProject(ctx context.Context, b personalassistant.KnowledgeBinding, p *ideaProject) (string, error) {
	if p.Target == nil || p.Target.Blocked || p.Target.Workspace != "" || p.Target.identity == "" {
		return "", homecategories.ErrChanged
	}
	return s.folderDigest.ReviewSelectedSoftware(ctx, b, p.Path, p.Target.identity, p.source.Marker)
}
