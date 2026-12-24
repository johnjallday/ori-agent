package server

import (
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// projectStageFor is the stage the owner gave a workspace's own song in its
// Base, for a plugin operation whose manifest asks for it. The Base is the one
// the song's own link names, so a record that another Base kept from before the
// song moved is never read. Anything that is not a listed song with a stage, or
// cannot be read, answers "": it never fails the operation.
func (b *ServerBuilder) projectStageFor(workspaceID string) string {
	if b == nil || b.workspaceStore == nil {
		return ""
	}
	song, err := b.workspaceStore.Get(workspaceID)
	if err != nil || song == nil || song.Status == workspace.StatusTrashed || song.Status == workspace.StatusMissing {
		return ""
	}
	link := song.GetAssistantProjectLink()
	if link == nil || link.StationWorkspaceID == "" || workspace.AssistantProjectLinkIsResource(link) {
		return ""
	}
	// The library checks the Base itself against this: its owner, its program and
	// that it is not in the Trash.
	key := link.Key.Normalize()
	stage, err := projectlibrary.NewStore(b.workspaceStore).StageForWorkspace(projectlibrary.Scope{
		OwnerUserID: song.OwnerUserID, HomeID: link.StationWorkspaceID, ProviderID: key.PluginID, ProgramID: key.ProgramID,
	}, workspaceID)
	if err != nil {
		return ""
	}
	return stage
}
