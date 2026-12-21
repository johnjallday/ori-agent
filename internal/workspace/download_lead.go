package workspace

import "github.com/johnjallday/ori-agent/internal/types"

// DownloadLead is who the Mailroom shows for a workspace: its lead's name and
// what the shared portrait renderer needs. It is for display only, and is
// known without a model, a provider or a chat check.
type DownloadLead struct {
	Lead                  string                 `json:"lead"`
	WorkspaceCopy         bool                   `json:"workspace_copy"`
	Appearance            *types.AgentAppearance `json:"appearance,omitempty"`
	AppearanceWorkspaceID string                 `json:"appearance_workspace_id,omitempty"`
	// Folder is the saved agent's own folder on this Mac, also when the
	// workspace shows its own copy of that agent. It tells the agent from a
	// later one given the same name. Empty for an agent only the workspace
	// holds. Never sent to a page.
	Folder string `json:"-"`
}

// SetDownloadLead resolves a workspace's lead by name, nil when its record is
// gone. It is initialization-only.
func (h *HTTPHandler) SetDownloadLead(resolve func(workspaceID, name string) *DownloadLead) {
	h.downloadLead = resolve
}

// leadOf reads the lead again at every answer, so a change shows without a
// restart, in a notice that is already open too.
func (h *HTTPHandler) leadOf(ws *Workspace) *DownloadLead {
	name := ws.EntryAgentName()
	if name == "" || h.downloadLead == nil {
		return nil
	}
	return h.downloadLead(ws.ID, name)
}
