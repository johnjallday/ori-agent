package sessionhttp

import (
	"context"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderpath"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type lookRequest struct {
	Introductions []guideIntroduction `json:"introductions,omitempty"`
	Focus         []int               `json:"focus,omitempty"`
	Investigate   *lookInvestigation  `json:"investigate,omitempty"`
	Omit          []int               `json:"omit,omitempty"`
	Exclude       []string            `json:"exclude,omitempty"`
	Pages         int                 `json:"pages,omitempty"`
	Inspection    string              `json:"inspection,omitempty"`
	Snapshot      string              `json:"snapshot"`
	Selection     []string            `json:"selection"`
}

type lookCatalog struct {
	Snapshot  string       `json:"snapshot"`
	Labels    []groupLabel `json:"labels"`
	folders   map[string]workspace.DirectoryReference
	protected []string
}

// Opening a review uses the collection records only. Even the availability
// of an external folder is checked only after the owner selects it.
func (h *Handler) lookSources(ctx context.Context, ws *workspace.Workspace, g *baseGuide) (lookCatalog, error) {
	c := lookCatalog{Labels: []groupLabel{}, folders: map[string]workspace.DirectoryReference{}}
	own, err := h.workspaceStore.GetFolderPath(ws.ID)
	if err != nil || own == "" {
		return c, workspace.ErrSourceChanged
	}
	for _, ref := range ws.DirectoryReferences {
		if ref.Purpose != "" || ref.ID == "" || ref.WorkspaceID != "" && ref.WorkspaceID != ws.ID {
			c.protected = append(c.protected, ref.Path)
		}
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
		if welcomeText(row.Title, 255) && !workspace.ContainedEntryExcluded(row.Title) && (row.Kind != "File" || !workspace.BaseReviewExcluded(row.Title, false)) {
			c.Labels = append(c.Labels, row)
		}
	}
	collection, err := h.readCollection(ctx, ws.OwnerUserID, ws.ID)
	if err != nil {
		return c, err
	}
	c.Snapshot = baseProof("base-look", g.Revision, ws.Version, collection.Revision, c.Labels, c.folders, c.protected)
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
	if (a.Action == "look_read" || a.Action == "look_follow") != (a.Look.Investigate != nil) {
		_ = orihttp.RespondBadRequest(w, "Choose one reviewed document.")
		return
	}
	guide := strings.HasPrefix(a.Action, "look_guide_")
	if guide != (a.Look.Introductions != nil) || len(a.Look.Introductions) > maxLookHighlights {
		_ = orihttp.RespondBadRequest(w, "Choose up to six introductions.")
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
	result, err := h.inspectBase(r.Context(), catalog, *a.Look, a.Action == "look_inspect")
	// Removing items across multiple project selections can exceed one
	// preview's limit. The inspection still bounds the full set of removals.
	if err != nil || len(a.Look.Omit) > len(result.Labels) || len(a.Look.Focus) > maxLookHighlights {
		_ = orihttp.RespondConflict(w, lookChanged)
		return
	}
	if a.Action == "look_inspect" {
		result.Folders = result.briefs(nil)
		result.Introductions = result.guideSources(*a.Look)
		_ = orihttp.RespondSuccess(w, result)
		return
	}
	if guide {
		h.reviewProjectGuide(w, r, ws, g, a, result)
		return
	}
	h.shareLook(w, r, ws, g, a, result)
}
