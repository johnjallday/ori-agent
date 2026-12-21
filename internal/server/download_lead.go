package server

import (
	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// downloadLead is the face behind the Mailroom's counter: the workspace's own
// copy of its lead, otherwise the saved agent. It asks nothing of a model, so
// a lead with no model, no provider or a pause is still the lead. An agent
// whose record is gone is nobody.
func (b *ServerBuilder) downloadLead(workspaceID, name string) *workspace.DownloadLead {
	if name == "" {
		return nil
	}
	if b.workspaceStore != nil {
		if own, ok, err := b.workspaceStore.GetWorkspaceAgent(workspaceID, name); err == nil && ok && own != nil {
			lead := portraitOf(own, workspaceID, name, true)
			lead.Folder = b.agentFolder(name)
			return &lead
		}
	}
	if saved, resolved, ok := store.ResolveAgent(b.st, name); ok {
		lead := portraitOf(saved, workspaceID, name, false)
		lead.Folder = b.agentFolder(resolved)
		return &lead
	}
	return nil
}

// agentFolder is a saved agent's own folder: it says which agent of that name
// it is, for the suggestions saved for it, whether or not a workspace keeps a
// copy of it. An agent with no folder of its own has none.
func (b *ServerBuilder) agentFolder(name string) string {
	folders, ok := b.st.(interface{ AgentFolder(string) (string, bool) })
	if !ok {
		return ""
	}
	dir, _ := folders.AgentFolder(name)
	return dir
}

// portraitOf is what the shared portrait renderer needs and nothing else. As
// in ListWorkspaceAgentProfiles, a workspace-owned image must not resolve to a
// same-named global profile. Inactive image choices are left out.
func portraitOf(profile *agent.Agent, workspaceID, name string, copied bool) workspace.DownloadLead {
	lead := workspace.DownloadLead{Lead: name, WorkspaceCopy: copied}
	face := profile.Appearance
	if face == nil {
		return lead
	}
	lead.Appearance = &types.AgentAppearance{Mode: face.Mode, Generated: face.Generated}
	switch face.Mode {
	case types.AppearanceModeCharacter:
		lead.Appearance.Character = face.Character
	case types.AppearanceModeUploaded:
		lead.Appearance.Uploaded = face.Uploaded
		if profile.WorkspaceLocalConfigID != "" {
			lead.AppearanceWorkspaceID = workspaceID
		}
	}
	return lead
}
