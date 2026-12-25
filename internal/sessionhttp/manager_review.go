package sessionhttp

import (
	"net/http"

	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// ResolveManager is the authority for a single-folder handoff. The Home
// projection is only a hint. Never reassign an open review by display name.
func (h *Handler) ResolveManager(r *http.Request, id, link string, a workspace.ManagerAssignment) (workspace.ReviewManager, bool) {
	var no workspace.ReviewManager
	if h.store == nil || h.workspaceStore == nil || h.agentStore == nil || h.folderManager == nil || h.everydayAllowed == nil || a.HQ == "" || a.Area() == "" || a.Instance == "" {
		return no, false
	}
	ws, err := h.workspaceStore.Get(id)
	if err != nil || ws == nil || ws.ID != id || ws.OwnerUserID == "" || !h.everydayAllowed(r, ws.OwnerUserID) ||
		ws.ParentID != "" || !h.OrdinaryWorkspace(ws) || ws.SharedData[everydayRootKey] == nil || ws.SharedData[guidedPurposeKey] == documentsPurpose ||
		h.folderManager.EverydayHQ(r.Context(), ws.OwnerUserID) != a.HQ || link == "" || link != a.Link || link != ws.AnchorDirectoryReferenceID() {
		return no, false
	}
	ref, err := ws.GetDirectoryReference(link)
	if err != nil || ref == nil {
		return no, false
	}
	db, err := h.store.GetWorkspace(r.Context(), id)
	if err != nil || db == nil || workspaceAnchorDirectoryID(db) != link {
		return no, false
	}
	m, ok := h.folderReviewManager(db, ws, ref)
	if !ok || m.Area != a.Area() || m.Name != a.Name || m.Instance != a.Instance {
		return no, false
	}
	if m.Area == "documents" {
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

// Agent removal commits to the session store first. Require the same unique
// lead in both rosters, even if updating workspace.json failed. Home uses the
// same criteria so it never offers a review the manager cannot accept.
func (h *Handler) folderReviewManager(db *session.Workspace, ws *workspace.Workspace, ref *workspace.DirectoryReference) (workspace.ReviewManager, bool) {
	var no workspace.ReviewManager
	if h.agentStore == nil || ws.OwnerUserID == "" || db.ID != ws.ID || db.OwnerUserID != ws.OwnerUserID || db.ParentID != "" || ws.SharedData[guidedPurposeKey] == documentsPurpose ||
		(db.Status != "" && db.Status != session.WorkspaceStatusActive) {
		return no, false
	}
	kind, manager := h.anchorManager(ws, ref)
	if manager == "" || currentWorkspaceEntryAgentName(db) != manager {
		return no, false
	}
	lead, ok := ws.FindUniqueAgentInstance(manager, "")
	if !ok || lead.ID == "" || !lead.EntryPoint {
		return no, false
	}
	matches := 0
	for _, inst := range db.AgentInstances {
		if inst.EntryPoint || inst.Name == manager || inst.ID == lead.ID {
			if !inst.EntryPoint || inst.ID != lead.ID || inst.Name != manager || inst.RoleID != lead.RoleID {
				return no, false
			}
			matches++
		}
	}
	if matches != 1 {
		return no, false
	}
	profile, ok := h.agentStore.GetAgent(manager)
	if !ok || profile == nil || !profile.WorkspaceManager.ManagesWorkspace(ws.ID) {
		return no, false
	}
	root, _ := ws.SharedData[everydayRootKey].(string)
	return workspace.ReviewManager{Root: root, Name: manager, Instance: lead.ID, Area: kind, Character: profile.Appearance.CharacterCatalogID()}, root != ""
}
