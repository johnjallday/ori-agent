package sessionhttp

import (
	"context"
	"net/http"
	"os"
	"path/filepath"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// General Bases use the existing blank-project journal, without provider
// authority. Bind the review to the actual parent and nesting directory,
// including a replacement at the same path where file IDs are available.
func (h *Handler) interestDestination(scope projectlibrary.Scope, home *workspace.Workspace, offer *projectOffer) error {
	if scope.ProviderID != "" || scope.ProgramID != "" || !isInterestBase(home, scope.OwnerUserID) ||
		home.ID != scope.HomeID || h.workspaceStore == nil {
		return projectlibrary.ErrUnavailable
	}
	folder, err := h.workspaceStore.Get(home.ID)
	if err != nil || !isInterestBase(folder, scope.OwnerUserID) || folder.ID != home.ID ||
		folder.FolderSlug != home.FolderSlug || folder.ParentID != home.ParentID {
		return projectlibrary.ErrConflict
	}
	if !h.workspaceStore.CanNestChild(home.ID) {
		return workspace.ErrMaxNestingDepthExceeded
	}
	root, err := h.workspaceStore.GetFolderPath(home.ID)
	if err != nil || root == "" {
		return projectlibrary.ErrUnavailable
	}
	parent, err := os.Lstat(root)
	if err != nil || !parent.IsDir() {
		return projectlibrary.ErrUnavailable
	}
	destination := filepath.Join(root, workspace.SubWorkspacesDir)
	children, err := os.Lstat(destination)
	if err != nil || !children.IsDir() {
		return projectlibrary.ErrUnavailable
	}
	offer.Destination, offer.reviewedParent = destination, children
	offer.baseVersion = musicDigest(scope, home.ParentID, home.FolderSlug, home.CreatedAt,
		interestProjectAuthority(home), interestProjectAuthority(folder), destination,
		directoryid.Witness(parent), directoryid.Witness(children))
	return nil
}

// A first visit can save unrelated workspace metadata while the person is
// reviewing choices. Bind the offer to the actual team and access on both
// records. Publication still compares the primary row version in SQL.
func interestProjectAuthority(ws *workspace.Workspace) string {
	return musicDigest(ws.Name, ws.ProjectPath, ws.GetAgentInstances(), ws.DirectoryReferences,
		ws.AllowNativeMCPCLI, ws.GetRuntimeState(), ws.MCPBindings, ws.AgentMCPAccess,
		ws.SkillBindings, ws.AgentSkillAccess, ws.ToolboxAssignments)
}

func (h *Handler) interestProjectOccupied(ctx context.Context, destination, name string) bool {
	slug := workspace.Slugify(name)
	_, err := os.Lstat(filepath.Join(destination, slug))
	return !os.IsNotExist(err) || h.workspaceSlugOccupied(ctx, slug, "") ||
		h.findTrashTwin(ctx, name, slug, session.WorkspaceKindWorkspace) != nil
}

func projectNameTaken(w http.ResponseWriter) {
	respondCollected(w, http.StatusConflict, "review_changed", "That name belongs to an existing workspace or one in Trash. Choose another name or check Trash.")
}

// In particular, an interrupted confirmation cannot add copies to a
// workspace that has since gained a team, a different purpose or access.
func unassistedInterestProject(ws *workspace.Workspace, scope projectlibrary.Scope, run *musicRun) bool {
	return manualWorkspace(ws) && ws.SharedData[scratchProjectKey] == musicDigest(scope, run.token, run.musicReview) &&
		ws.FolderSlug == workspace.Slugify(run.Draft.Name) && ws.ProjectPath == "" && ws.GetAssistantProgramState() == nil &&
		len(ws.MCPBindings) == 0 && len(ws.AgentMCPAccess) == 0 && len(ws.ToolboxAssignments) == 0 &&
		len(ws.SkillBindings) == 0 && len(ws.AgentSkillAccess) == 0 && len(ws.Tasks) == 0 && len(ws.ScheduledTasks) == 0
}
