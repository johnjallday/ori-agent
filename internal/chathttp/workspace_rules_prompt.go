package chathttp

import "github.com/johnjallday/ori-agent/internal/workspace"

// workspaceStandingPrompt is what the owner set for every run in this
// workspace: its approved rules and its goal's Boundaries (workspace-rules FR1,
// FR10–FR12). The chat handler appends it after the agent's own prompt
// variables are resolved and after the advice-only substitution, so neither
// switches it off. A waiting rule is never in it.
func (h *Handler) workspaceStandingPrompt(routeCtx normalizedChatRouteContext) string {
	if h == nil || h.workspaceStore == nil || !shouldAttachWorkspaceSnapshot(routeCtx) {
		return ""
	}
	ws, err := h.workspaceStore.Get(routeCtx.WorkspaceID)
	if err != nil || ws == nil {
		return ""
	}
	var folders workspace.FolderResolver
	if h.fileStore != nil {
		folders = h.fileStore
	}
	return workspace.WorkspaceStandingSection(folders, ws, true)
}
