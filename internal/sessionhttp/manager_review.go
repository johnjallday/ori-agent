package sessionhttp

import (
	"net/http"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// ResolveManager is the authority for a single-folder handoff. The Home
// projection is only a hint. Never reassign an open review by display name.
func (h *Handler) ResolveManager(r *http.Request, id, link string, a workspace.ManagerAssignment) (workspace.ReviewManager, bool) {
	var no workspace.ReviewManager
	if h.workspaceStore == nil || h.agentStore == nil || h.folderManager == nil || h.everydayAllowed == nil || a.HQ == "" || a.Area() == "" || a.Instance == "" {
		return no, false
	}
	ws, err := h.workspaceStore.Get(id)
	if err != nil || ws == nil || ws.ID != id || ws.OwnerUserID == "" || !h.everydayAllowed(r, ws.OwnerUserID) ||
		ws.ParentID != "" || !h.OrdinaryWorkspace(ws) || ws.SharedData[everydayRootKey] == nil || ws.SharedData[guidedPurposeKey] == documentsPurpose ||
		h.folderManager.EverydayHQ(r.Context(), ws.OwnerUserID) != a.HQ || link == "" || link != ws.AnchorDirectoryReferenceID() {
		return no, false
	}
	ref, err := ws.GetDirectoryReference(link)
	if err != nil || ref == nil {
		return no, false
	}
	kind, manager := h.anchorManager(ws, ref)
	if kind != a.Area() || manager == "" || manager != a.Name {
		return no, false
	}
	lead, ok := ws.FindUniqueAgentInstance(manager, "")
	if !ok || !lead.EntryPoint || lead.ID != a.Instance {
		return no, false
	}
	profile, ok := h.agentStore.GetAgent(manager)
	if !ok || profile == nil || !profile.WorkspaceManager.ManagesWorkspace(id) {
		return no, false
	}
	root, _ := ws.SharedData[everydayRootKey].(string)
	m := workspace.ReviewManager{Root: root, Name: manager, Instance: lead.ID, Area: kind, Character: profile.Appearance.CharacterCatalogID()}
	if kind == "documents" {
		m.Collection = func() any {
			if room, _ := h.overviewAnchor(ws, ref); room != "documents" || h.folderSearch == nil {
				return nil
			}
			report, err := h.folderManager.DocumentsFirstLook(ws.OwnerUserID, id)
			if err != nil {
				return nil
			}
			return report
		}
	}
	return m, true
}
