package projectlibrary

import (
	"slices"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// StageForWorkspace is the stage the owner gave the song linked to workspaceID,
// as it stands in the Home's library now, or "" when the Home does not list the
// workspace, no record links to it, or no stage is set. Records that disagree
// answer "": the host does not choose between the owner's own words.
func (s *Store) StageForWorkspace(scope Scope, workspaceID string) (string, error) {
	doc, state, err := s.readSnapshot(scope)
	if err != nil {
		return "", err
	}
	if workspaceID == "" || !slices.Contains(state.LinkedProjectIDs, workspaceID) {
		return "", nil
	}
	linkID := workspace.AssistantProjectLinkID(scope.HomeID, workspaceID)
	stage, found := "", false
	for _, entry := range doc.Entries {
		if entry.Link == nil || entry.Link.WorkspaceID != workspaceID || entry.Link.LinkID != linkID {
			continue
		}
		if found && entry.Fields.Stage != stage {
			return "", nil
		}
		stage, found = entry.Fields.Stage, true
	}
	return stage, nil
}
