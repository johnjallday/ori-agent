package sessionhttp

import (
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// navigationKind uses the visible tree's route and the same saved evidence as a
// manual visit. An unreadable or mismatched record keeps its ordinary link.
func (h *Handler) navigationKind(owner string, row *session.Workspace, disk *workspace.Workspace) string {
	if owner == "" || row.OwnerUserID != owner || row.ID == "" || row.FolderSlug == "" ||
		row.Status != session.WorkspaceStatusActive || disk == nil || disk.ID != row.ID ||
		disk.FolderSlug != row.FolderSlug || disk.ParentID != row.ParentID || disk.GetStatus() != workspace.StatusActive {
		return ""
	}
	if row.Kind != session.WorkspaceKindGroup {
		if id := disk.AnchorDirectoryReferenceID(); id != "" && LinkedLookOwner(disk) == owner && h.OrdinaryWorkspace(disk) {
			if ref, err := disk.GetDirectoryReference(id); err == nil {
				return h.knownAnchorKind(disk, ref)
			}
		}
		return ""
	}

	// Only candidates need a full read from the primary store. A template,
	// artwork or manager on an ordinary group cannot identify a Base.
	if disk.Kind != "group" || disk.OwnerUserID != owner || h.workspaceTaskStore == nil ||
		(!isInterestBase(disk, owner) && disk.GetAssistantProgramState() == nil) {
		return ""
	}
	live, err := h.workspaceTaskStore.Get(row.ID)
	if err != nil || live == nil || live.ID != row.ID || live.OwnerUserID != owner ||
		live.Kind != "group" || live.FolderSlug != row.FolderSlug || live.ParentID != row.ParentID ||
		live.GetStatus() != workspace.StatusActive {
		return ""
	}
	if isInterestBase(live, owner) && isInterestBase(disk, owner) {
		return "base"
	}
	current, saved := providerIdentity(live), providerIdentity(disk)
	if current == nil || saved == nil || *current != *saved || !h.HasHomeExperience(live) {
		return ""
	}
	if current.PluginID == musicProviderID && current.ProgramID == musicProgramID {
		return "music"
	}
	return "provider"
}

func providerIdentity(ws *workspace.Workspace) *workspace.AssistantProgramHomeOwner {
	if _, marked := ws.GetSharedData(interestBaseKey); marked {
		return nil
	}
	if _, removed := ws.GetSharedData(workspace.RemovedAssistantProgramStateKey); removed || ws.GetAssistantProjectLink() != nil {
		return nil
	}
	state := ws.GetAssistantProgramState()
	if state == nil {
		return nil
	}
	provider := state.HomeProvider
	if provider == nil && state.GroupTemplate != nil {
		provider = state.GroupTemplate.ProgramHomeOwner
	}
	key := state.Key.Normalize()
	if provider == nil || !provider.Valid() || key.OwnerUserID != ws.OwnerUserID ||
		provider.PluginID != key.PluginID || provider.ProgramID != key.ProgramID {
		return nil
	}
	return provider
}
