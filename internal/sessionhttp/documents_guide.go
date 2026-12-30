package sessionhttp

import (
	"context"
	"database/sql"
	"net/http"
	"path/filepath"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/platform"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// SetGuideFolderOpener supplies the native file manager for local guide reviews.
func (h *Handler) SetGuideFolderOpener(open func(string) error) {
	h.openGuideFolder = open
}

// Only Quick setup Documents shares the portable guide with general Bases.
// No interview, project setup actions or file access transfer with it.
func (h *Handler) readManagerGuide(ctx context.Context, ws *workspace.Workspace, owner string) (*baseGuide, error) {
	if ws.Kind != "workspace" {
		return h.readBaseGuide(ctx, ws, owner)
	}
	if h.workspaceStore == nil || h.store == nil || owner == "" || ws.OwnerUserID != owner || ws.Shape() != workspace.ShapeAnchored ||
		ws.SharedData[guidedPurposeKey] == documentsPurpose || !h.OrdinaryWorkspace(ws) {
		return nil, sql.ErrNoRows
	}
	ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID())
	if err != nil || ref == nil {
		return nil, sql.ErrNoRows
	}
	kind, manager := h.anchorManager(ws, ref)
	lead, ok := ws.FindUniqueAgentInstance(manager, "")
	if kind != "documents" || manager == "" || !ok {
		return nil, sql.ErrNoRows
	}
	agent, present, err := h.workspaceStore.GetWorkspaceAgent(ws.ID, manager)
	if err != nil || !present || agent == nil || agent.Status == types.AgentStatusDisabled {
		return nil, sql.ErrNoRows
	}
	key := musicDigest("documents", owner, ws.ID, lead.ID, manager, ref.ID, ws.SharedData[everydayRootKey])
	g, err := h.readBoundGuide(ctx, ws, owner, key)
	if err == nil && g.FileStatus != "unavailable" && filepath.IsAbs(g.target.Path) {
		g.WorkspacePath = filepath.Dir(g.target.Path)
	}
	return g, err
}

func (h *Handler) documentsGuideAction(w http.ResponseWriter, r *http.Request, ws *workspace.Workspace, g *baseGuide, a guideAction) {
	if a.Look == nil && a.Organize == nil && a.Preferences == nil && a.Step == 0 && len(a.Titles) == 0 {
		switch a.Action {
		case "open_guide_folder":
			// BaseGuide checked this revision against the current workspace.
			// Never accept a path from the browser.
			if a.Guide == nil && !a.WriteFile && a.Review == "" && g.WorkspacePath != "" {
				if h.openGuideFolder == nil || h.openGuideFolder(g.WorkspacePath) != nil {
					_ = orihttp.RespondInternalError(w, "Couldn’t open the workspace folder. Copy the path to open it manually.")
					return
				}
				_ = orihttp.RespondSuccess(w, map[string]bool{"opened": !platform.DesktopOpenDisabled()})
				return
			}
		case "preview_guide_file", "approve_guide_file":
			if a.Guide == nil && !a.WriteFile {
				h.reviewGuideFile(w, r, ws, g, a)
				return
			}
		case "save_documents_guide", "replace_documents_guide":
			create := a.Action == "save_documents_guide" && (g.FileStatus == "new" || g.FileStatus == "missing")
			replace := a.Action == "replace_documents_guide" && g.FileStatus == "saved"
			if (create || replace) && a.WriteFile && a.Review == "" && a.Guide.valid() && a.Guide.Name == "Documents" && a.Guide.Scope == "context" {
				g.Guide = a.Guide
				h.commitBaseGuide(w, r, ws, g, "edit_guide")
				return
			}
		}
	}
	_ = orihttp.RespondBadRequest(w, "Check the Documents guide and review the current BASE.md before saving.")
}
