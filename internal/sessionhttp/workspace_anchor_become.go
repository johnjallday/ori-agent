package sessionhttp

// A workspace becomes the place of the folder linked to it
// (linked-folder-becomes-place PRD 2–20). This is the one way an existing
// workspace acquires an anchored folder, and only on the person's press in the
// folder's report: never by inference, never from another path. The link's own
// directory reference becomes the anchor, so the write access the link carries
// (a grant keyed by that reference's ID) is kept exactly as it was.

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/session"
	agentstore "github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacemanager"
)

// LinkedPlaceCheck is what a linked folder may become now. It changes nothing.
type LinkedPlaceCheck struct {
	// Become: the workspace may become this folder's place.
	Become bool
	// Writable: agents can change files in the folder through its link.
	Writable bool
	// ManagerFrom and ManagerTo: the lead is this workspace's own Manager with
	// the name made from the workspace's, and the name it would take.
	ManagerFrom, ManagerTo string
}

// errBecomeOtherFolders: the workspace links another folder.
var errBecomeOtherFolders = errors.New("the workspace links another folder")

// linkedPlaceLink is the owner's active, ordinary workspace and its plain link.
func (h *Handler) linkedPlaceLink(owner, workspaceID, link string) (*workspace.Workspace, *workspace.DirectoryReference, bool) {
	store := h.anchorStore()
	if store == nil || owner == "" || workspaceID == "" || link == "" {
		return nil, nil, false
	}
	ws, err := store.Get(workspaceID)
	if err != nil || ws == nil || ws.ID != workspaceID || LinkedLookOwner(ws) != owner {
		return nil, nil, false
	}
	if status := ws.GetStatus(); (status != "" && status != workspace.StatusActive) || !h.OrdinaryWorkspace(ws) {
		return nil, nil, false
	}
	ref, err := ws.GetDirectoryReference(link)
	if err != nil || ref == nil || ref.ID != link || strings.TrimSpace(ref.Purpose) != "" || !filepath.IsAbs(ref.Path) {
		return nil, nil, false
	}
	return ws, ref, true
}

func (h *Handler) anchorStore() workspace.Store {
	if h.workspaceTaskStore != nil {
		return h.workspaceTaskStore
	}
	if h.workspaceStore != nil {
		return h.workspaceStore
	}
	return nil
}

// LinkedPlaceCheck reads what the folder at link may become. renameTo is the
// workspace's name after the rename tick, "" when none is offered.
func (h *Handler) LinkedPlaceCheck(owner, workspaceID, link, renameTo string) LinkedPlaceCheck {
	ws, ref, ok := h.linkedPlaceLink(owner, workspaceID, link)
	if !ok {
		return LinkedPlaceCheck{}
	}
	out := LinkedPlaceCheck{Writable: ws.HasLinkedFolderWrite(link)}
	out.Become = h.mayBecome(ws, ref) == nil
	if out.Become && renameTo != "" {
		out.ManagerFrom, out.ManagerTo = h.defaultManagerRename(ws, renameTo)
	}
	return out
}

// mayBecome says why the workspace may not become the folder's place, or nil:
// it has an anchored folder already, it links another folder, or the folder
// fails creation's anchor validation where it stands (missing, a symlink,
// inside the Workspace Directory, holding a workspace, or another workspace's).
func (h *Handler) mayBecome(ws *workspace.Workspace, ref *workspace.DirectoryReference) error {
	if ws.IsAnchored() {
		return errors.New("the workspace already has an anchored folder")
	}
	ownFolder := ""
	if h.workspaceStore != nil {
		if path, err := h.workspaceStore.GetFolderPath(ws.ID); err == nil {
			ownFolder = path
		}
	}
	for _, other := range ws.DirectoryReferences {
		if other.ID == ref.ID || strings.TrimSpace(other.Purpose) != "" || !filepath.IsAbs(other.Path) {
			continue
		}
		// The workspace's own folder is not a linked folder (PRD 1: notes,
		// tickets and stored files do not count).
		if ws.ViewLinkedFolder(other, ownFolder).Internal {
			continue
		}
		return errBecomeOtherFolders
	}
	if _, err := h.validateAnchorPath(ref.Path, ws.ID); err != nil {
		return err
	}
	return nil
}

// defaultManagerRename names the lead's new name when the lead is this
// workspace's own Manager still named after the workspace: the next free
// "<renameTo> Manager" (PRD 8, 13). A name the person chose, or a lead that is
// not this workspace's own Manager, is left alone.
func (h *Handler) defaultManagerRename(ws *workspace.Workspace, renameTo string) (string, string) {
	lead := strings.TrimSpace(ws.EntryAgentName())
	if lead == "" || h.agentStore == nil || !defaultManagerName(lead, ws.Name) {
		return "", ""
	}
	profile, ok := h.agentStore.GetAgent(lead)
	if !ok || profile == nil || !profile.WorkspaceManager.ManagesWorkspace(ws.ID) {
		return "", ""
	}
	// An agent another workspace also uses keeps its name everywhere.
	if reader, ok := h.store.(session.AgentReferenceReader); ok {
		if elsewhere, err := reader.HasWorkspaceAgentReference(context.Background(), lead, ws.ID); err != nil || elsewhere {
			return "", ""
		}
	}
	taken := workspacemanager.TakenIn(h.agentStore.ListAgents())
	to := workspacemanager.Propose(renameTo, func(name string) bool {
		return !strings.EqualFold(name, lead) && taken(name)
	})
	if to == "" || strings.EqualFold(to, lead) {
		return "", ""
	}
	return lead, to
}

// defaultManagerName says name is the one a Manager gets from the workspace's
// name: "<Workspace> Manager", or that with " 2", " 3", … when it was taken.
func defaultManagerName(name, workspaceName string) bool {
	base := workspacemanager.BaseName(workspaceName)
	if strings.EqualFold(name, base) {
		return true
	}
	rest, ok := strings.CutPrefix(strings.ToLower(name), strings.ToLower(base)+" ")
	if !ok || rest == "" {
		return false
	}
	for _, r := range rest {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// BecomeLinkedFolderPlace makes the link the workspace's anchored folder: the
// commit. Under the lock every anchor write takes, it checks again that the
// link still points at root, that the folder there is still the one that was
// looked at (witness), that lead still leads, and every condition of
// LinkedPlaceCheck.Become, through creation's own validation. The link's
// reference, its ID and its grant are kept; nothing in the folder is read.
func (h *Handler) BecomeLinkedFolderPlace(_ context.Context, owner, workspaceID, link, root, witness, lead string) error {
	unlock := projectconnection.LockAttachCommit()
	defer unlock()
	unverified := &FolderAgentRefusal{Code: "folder_unavailable", Status: http.StatusConflict,
		Message: "This folder could not be verified. Look further to check it again. Nothing was changed."}
	ws, ref, ok := h.linkedPlaceLink(owner, workspaceID, link)
	if !ok || filepath.Clean(ref.Path) != filepath.Clean(root) || witness == "" || folderIdentity(ref.Path) != witness {
		return unverified
	}
	if current := strings.TrimSpace(ws.EntryAgentName()); current == "" || current != lead {
		return &FolderAgentRefusal{Code: "lead_changed", Status: http.StatusConflict,
			Message: "This workspace's lead changed. Look further to check again. Nothing was changed."}
	}
	if instance, ok := ws.FindUniqueAgentInstance(lead, ""); !ok || instance == nil {
		return &FolderAgentRefusal{Code: "lead_changed", Status: http.StatusConflict,
			Message: "This workspace's lead changed. Look further to check again. Nothing was changed."}
	}
	if err := h.mayBecome(ws, ref); err != nil {
		var anchorErr *anchorPathError
		if errors.As(err, &anchorErr) {
			return &FolderAgentRefusal{Code: anchorErr.Code, Message: anchorErr.Message + " Nothing was changed.", Status: http.StatusConflict, Duplicate: anchorErr.Duplicate}
		}
		return &FolderAgentRefusal{Code: "become_changed", Status: http.StatusConflict,
			Message: "This workspace links other folders now. Nothing was changed."}
	}
	return h.anchorStore().Update(workspaceID, func(current *workspace.Workspace) error {
		// The same checks, on the copy being written.
		if current.IsAnchored() {
			return &FolderAgentRefusal{Code: "become_changed", Status: http.StatusConflict,
				Message: "This workspace already has its own folder. Nothing was changed."}
		}
		again, err := current.GetDirectoryReference(link)
		if err != nil || again == nil || filepath.Clean(again.Path) != filepath.Clean(root) || strings.TrimSpace(again.Purpose) != "" {
			return unverified
		}
		current.SetSharedData(workspace.AnchorDirectoryReferenceIDKey, link)
		current.SetSharedData(workspace.PrimaryDirectoryIDKey, link)
		return nil
	})
}

// RenameBecamePlace is the rename tick, after the commit (PRD 13, 14): the
// workspace is renamed the way Settings renames it, and its own Manager, still
// named after it, the way an agent is renamed, with its conversations and
// everything in the workspace that names it following. Each that cannot be
// renamed keeps its name; failed says which, in one sentence. Nothing that was
// renamed is undone.
func (h *Handler) RenameBecamePlace(ctx context.Context, owner, workspaceID, name, managerFrom, managerTo string) (workspaceName, managerName, failed string) {
	store := h.anchorStore()
	if store == nil {
		return "", "", "Nothing was renamed."
	}
	ws, err := store.Get(workspaceID)
	if err != nil || ws == nil || LinkedLookOwner(ws) != owner {
		return "", "", "Nothing was renamed."
	}
	oldName := ws.Name
	var kept []string
	if strings.TrimSpace(name) != "" && name != oldName {
		row, err := h.store.GetWorkspace(ctx, workspaceID)
		if err == nil {
			err = h.renameWorkspace(ctx, row, name, "")
		}
		if err != nil {
			logger.Warn("A workspace that became a folder's place kept its name", logger.Fields{"workspace_id": workspaceID, "error": err.Error()})
			kept = append(kept, oldName)
		} else {
			workspaceName = row.Name
		}
	}
	if managerFrom != "" && managerTo != "" {
		if err := h.renameOwnManager(ctx, workspaceID, managerFrom, managerTo); err != nil {
			logger.Warn("A became place's Manager kept its name", logger.Fields{"workspace_id": workspaceID, "error": err.Error()})
			kept = append(kept, managerFrom)
		} else {
			managerName = managerTo
		}
	}
	switch len(kept) {
	case 1:
		failed = kept[0] + " kept its name: Ori could not rename it. Rename it in Settings if you want to."
	case 2:
		failed = kept[0] + " and " + kept[1] + " kept their names: Ori could not rename them. Rename them in Settings if you want to."
	}
	return workspaceName, managerName, failed
}

// renameOwnManager renames the workspace's own Manager from to to, the way an
// agent is renamed: the definition must not have changed on disk since Ori
// loaded it, and the agent must be no other workspace's.
func (h *Handler) renameOwnManager(ctx context.Context, workspaceID, from, to string) error {
	store := h.anchorStore()
	ws, err := store.Get(workspaceID)
	if err != nil || ws == nil || !strings.EqualFold(strings.TrimSpace(ws.EntryAgentName()), from) {
		return errors.New("the workspace's lead changed")
	}
	profile, ok := h.agentStore.GetAgent(from)
	if !ok || profile == nil || !profile.WorkspaceManager.ManagesWorkspace(workspaceID) {
		return errors.New("the lead is not this workspace's own Manager")
	}
	if reader, ok := h.store.(session.AgentReferenceReader); ok {
		if elsewhere, err := reader.HasWorkspaceAgentReference(ctx, from, workspaceID); err != nil || elsewhere {
			return errors.New("another workspace uses this agent")
		}
	}
	// The same guard the Agents page's save makes before a rename: an edit on
	// disk since Ori loaded the agent is refused, never carried or overwritten.
	if _, err := agentstore.MutateDefinition(h.agentStore, from, func(*agent.Agent) error { return nil }); err != nil {
		return err
	}
	renamer, ok := h.agentStore.(agentstore.AgentRenamer)
	if !ok {
		return errors.New("agents cannot be renamed here")
	}
	if err := renamer.RenameAgent(from, to); err != nil {
		return err
	}
	if rekeyer, ok := h.store.(session.AgentSessionRekeyer); ok {
		if _, err := rekeyer.RekeyAgentSessions(ctx, from, to); err != nil {
			logger.Error("A renamed Manager's conversations kept its old name", logger.Fields{"workspace_id": workspaceID, "error": err.Error()})
		}
	}
	h.followAgentName(ctx, from, to)
	h.followReturnedManagerName(workspaceID, from, to)
	h.invalidateAgentRoster()
	return nil
}

// folderIdentity is a folder's physical identity, read without following a
// symlink; "" when nothing, or not a folder, is there.
func folderIdentity(path string) string {
	info, err := os.Lstat(path) // #nosec G304 G703 -- a folder the owner linked; only its identity is read
	if err != nil || !info.IsDir() {
		return ""
	}
	return directoryid.Witness(info)
}
