package sessionhttp

import (
	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspaceroles"
)

// An interior is a display hint, not a Files selection or an agent grant.
// In particular, don't turn on either map's Downloads polling for Quick setup.
func (h *Handler) overviewAnchor(ws *workspace.Workspace, ref *workspace.DirectoryReference) (kind, manager string) {
	if ws == nil || ref == nil || ref.ID == "" || ref.ID != ws.AnchorDirectoryReferenceID() || ref.WorkspaceID != ws.ID || ref.Purpose != "" ||
		(ws.GetStatus() != "" && ws.GetStatus() != workspace.StatusActive) || h.folderManager == nil {
		return "", ""
	}
	uses, legacy := h.managerSlot(ws)
	if !uses {
		return "", ""
	}
	identity := directoryid.At(ref.Path)
	if identity == "" {
		return "", ""
	}
	if saved, quick := ws.SharedData[everydayRootKey]; quick && saved != identity {
		return "", ""
	}
	// KnownRootPolicy's first match suffices for a station, not for choosing
	// a whole room when two system folders resolve to the same directory.
	for _, key := range everydayKeys {
		if root, err := h.folderManager.EverydayRoot(key); err == nil && directoryid.At(root) == identity {
			if kind != "" {
				return "", ""
			}
			kind = key
		}
	}
	if kind == "" {
		return "", ""
	}
	lead, ok := ws.FindUniqueAgentInstance(ws.EntryAgentName(), "")
	if !ok || !lead.EntryPoint || lead.ID == "" || lead.Name == "" {
		return "", ""
	}
	for _, other := range ws.GetAgentInstances() {
		if other.ID != lead.ID && (other.EntryPoint || other.RoleID == blankManagerRoleID) {
			return "", ""
		}
	}
	in := managerRosterInput(ws, legacy)
	in.Lookup = h.managerLookup(ws, legacy)
	if workspaceroles.Build(in).EntryAgentName != lead.Name {
		return "", ""
	}
	return kind, lead.Name
}
