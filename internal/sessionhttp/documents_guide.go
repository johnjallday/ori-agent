package sessionhttp

import (
	"context"
	"database/sql"
	"net/http"
	"path/filepath"
	"slices"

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
	if err != nil {
		return nil, err
	}
	if g.FileStatus != "unavailable" && filepath.IsAbs(g.target.Path) {
		g.WorkspacePath = filepath.Dir(g.target.Path)
	}
	// The manager is left out on purpose: a dismissal is the owner's.
	g.root = musicDigest("documents-topics", owner, ws.ID, ref.ID, ws.SharedData[everydayRootKey])
	g.topics, g.topicsError = readGuideTopics(ctx, h.store.DB(), owner, ws.ID, g.root)
	for _, t := range g.topics {
		g.Topics = append(g.Topics, t.guideTopic)
	}
	return g, nil
}

func (h *Handler) documentsGuideAction(w http.ResponseWriter, r *http.Request, ws *workspace.Workspace, g *baseGuide, a guideAction) {
	saves := slices.Contains([]string{"save_documents_guide", "replace_documents_guide"}, a.Action)
	if a.Look == nil && a.Organize == nil && a.Preferences == nil && a.Step == 0 && len(a.Titles) == 0 && (saves || a.Update == "") &&
		(saves || a.Action == "skip_guide_topic" || len(a.Topics) == 0 && a.Evidence == nil) && validGuideTopics(a.Topics, a.Evidence) {
		switch a.Action {
		case "skip_guide_topic":
			if a.Guide == nil && !a.WriteFile && a.Review == "" {
				h.skipGuideTopics(w, r, ws, g, a)
				return
			}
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
				g.Guide, g.settling, g.evidence, g.update = a.Guide, a.Topics, a.Evidence, a.Update
				if g.update != "" && openGuideUpdate(r.Context(), h.store.DB(), ws, g) != nil {
					_ = orihttp.RespondJSON(w, http.StatusGone, map[string]any{"error": "guide_update_settled",
						"message": "This suggestion was already saved or dismissed. Nothing was changed."})
					return
				}
				h.commitBaseGuide(w, r, ws, g, "edit_guide")
				return
			}
		}
	}
	_ = orihttp.RespondBadRequest(w, "Check the Documents guide and review the current BASE.md before saving.")
}
