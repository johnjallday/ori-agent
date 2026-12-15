package sessionhttp

import (
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspaceroles"
)

// An interior is a display hint, not a Files selection or an agent grant.
// In particular, don't turn on either map's Downloads polling for Quick setup.
func (h *Handler) knownAnchorKind(ws *workspace.Workspace, ref *workspace.DirectoryReference) (kind string) {
	if ws == nil || ref == nil || ref.ID == "" || ref.ID != ws.AnchorDirectoryReferenceID() || ref.WorkspaceID != ws.ID || ref.Purpose != "" ||
		(ws.GetStatus() != "" && ws.GetStatus() != workspace.StatusActive) || h.folderManager == nil {
		return ""
	}
	identity := directoryid.At(ref.Path)
	if identity == "" {
		return ""
	}
	if saved, quick := ws.SharedData[everydayRootKey]; quick && saved != identity {
		return ""
	}
	// KnownRootPolicy's first match suffices for a station, not for choosing
	// a whole room when two system folders resolve to the same directory.
	for _, key := range everydayKeys {
		if root, err := h.folderManager.EverydayRoot(key); err == nil && directoryid.At(root) == identity {
			if kind != "" {
				return ""
			}
			kind = key
		}
	}
	return kind
}

func (h *Handler) overviewAnchor(ws *workspace.Workspace, ref *workspace.DirectoryReference) (kind, manager string) {
	kind, manager = h.anchorManager(ws, ref)
	// The Documents room is a Library entry point. The metadata-only look
	// can still work on hosts without Files, but cannot grant Library access.
	if kind == "documents" && (h.documentsWitness == nil || h.documentsWitness(ref.Path, time.Time{}) == "") {
		return "", ""
	}
	return kind, manager
}

func (h *Handler) anchorManager(ws *workspace.Workspace, ref *workspace.DirectoryReference) (kind, manager string) {
	kind = h.knownAnchorKind(ws, ref)
	uses, legacy := h.managerSlot(ws)
	if !uses || kind == "" || ws.SharedData[workspace.EverydayVacancyKey] != nil {
		return "", ""
	}
	lead, ok := ws.FindUniqueAgentInstance(ws.EntryAgentName(), "")
	if !ok || !lead.EntryPoint || lead.ID == "" || lead.Name == "" {
		return "", ""
	}
	for _, other := range ws.GetAgentInstances() {
		if other.Name != lead.Name && (other.ID == lead.ID || other.EntryPoint || other.RoleID == blankManagerRoleID) {
			return "", ""
		}
	}
	in := managerRosterInput(ws, legacy)
	in.Lookup = h.managerLookup(ws, legacy)
	if workspaceroles.Build(in).EntryAgentName != lead.Name {
		return "", ""
	}
	// Guided Documents and linked looks use their own receipt checks. Quick
	// setup instead requires the original manager profile.
	if kind == "documents" {
		if ws.SharedData[everydayRootKey] == nil || ws.OwnerUserID == "" || ws.ParentID != "" || h.agentStore == nil {
			return "", ""
		}
		profile, ok := h.agentStore.GetAgent(lead.Name)
		if !ok || profile == nil || !profile.WorkspaceManager.ManagesWorkspace(ws.ID) {
			return "", ""
		}
	}
	return kind, lead.Name
}
