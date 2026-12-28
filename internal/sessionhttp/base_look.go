package sessionhttp

import (
	"context"
	"net/http"
	"path/filepath"

	"github.com/johnjallday/ori-agent/internal/folderpath"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type lookRequest struct {
	Snapshot  string   `json:"snapshot"`
	Selection []string `json:"selection"`
}

type lookCatalog struct {
	Snapshot string       `json:"snapshot"`
	Labels   []groupLabel `json:"labels"`
	folders  map[string]workspace.DirectoryReference
}

// Opening a review uses the collection records only. Even the availability
// of an external folder is checked only after the owner selects it.
func (h *Handler) lookSources(ctx context.Context, ws *workspace.Workspace, g *baseGuide) (lookCatalog, error) {
	c := lookCatalog{Labels: []groupLabel{}, folders: map[string]workspace.DirectoryReference{}}
	own, err := h.workspaceStore.GetFolderPath(ws.ID)
	if err != nil || own == "" {
		return c, workspace.ErrSourceChanged
	}
	all, _, err := h.collectionLabels(ctx, ws, func(ref workspace.DirectoryReference) bool {
		if !filepath.IsAbs(ref.Path) || folderpath.RootsOverlap(own, ref.Path) {
			return false
		}
		c.folders["folder:"+ref.BaseItemID()] = ref
		return true
	})
	if err != nil {
		return c, err
	}
	seen := map[string]bool{}
	for _, row := range all {
		if seen[row.Key] {
			return c, workspace.ErrSourceChanged
		}
		seen[row.Key] = true
		if welcomeText(row.Title, 255) && !workspace.ContainedEntryExcluded(row.Title) {
			c.Labels = append(c.Labels, row)
		}
	}
	collection, err := h.readCollection(ctx, ws.OwnerUserID, ws.ID)
	if err != nil {
		return c, err
	}
	c.Snapshot = baseProof("base-look", g.Revision, ws.Version, collection.Revision, c.Labels, c.folders)
	return c, nil
}

func (c lookCatalog) selected(req lookRequest) []groupLabel {
	if req.Snapshot == "" || req.Snapshot != c.Snapshot || len(req.Selection) > 64 {
		return nil
	}
	wanted := map[string]bool{}
	for _, key := range req.Selection {
		wanted[key] = true
	}
	var rows []groupLabel
	for _, row := range c.Labels {
		if wanted[row.Key] {
			rows = append(rows, row)
		}
	}
	if len(rows) != len(req.Selection) {
		return nil
	}
	return rows
}

const lookChanged = "Your Base or selection changed. Reopen Review my Base to check the latest materials."

func (h *Handler) reviewBase(w http.ResponseWriter, r *http.Request, ws *workspace.Workspace, g *baseGuide, a guideAction) {
	if a.Look == nil || a.Preferences != nil || a.Titles != nil || a.Organize != nil || a.Step != 0 {
		_ = orihttp.RespondBadRequest(w, "Choose materials from this Base.")
		return
	}
	catalog, err := h.lookSources(r.Context(), ws, g)
	if err != nil {
		_ = orihttp.RespondConflict(w, lookChanged)
		return
	}
	if a.Action == "look_sources" {
		_ = orihttp.RespondSuccess(w, catalog)
		return
	}
	rows := catalog.selected(*a.Look)
	if len(rows) == 0 || a.Action != "look_inspect" {
		_ = orihttp.RespondConflict(w, lookChanged)
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"labels": rows})
}
