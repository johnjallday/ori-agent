package workspace

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
)

// filesystemConnectionRefresher brings running file connections in line with a
// workspace that just changed (AgentRuntimeResolver).
type filesystemConnectionRefresher interface {
	RefreshFilesystemConnections(before, after *Workspace) error
}

// SetFilesystemConnectionRefresher wires the running connections a link change
// must reach.
func (h *HTTPHandler) SetFilesystemConnectionRefresher(refresher filesystemConnectionRefresher) {
	if h != nil {
		h.filesystemConnections = refresher
	}
}

// LinkedFolderLooks is the folder agent's look at a folder linked from one of
// the two doors (link-folder-look). The workspace package only reports links;
// the folder agent decides whether a look starts.
type LinkedFolderLooks interface {
	// WillLook says whether a folder linked here from a door gets a look: the
	// workspace is ordinary and has a lead.
	WillLook(ctx context.Context, ws *Workspace) bool
	// Linked starts the look at a folder just linked from a door, and says
	// whether one started. It never fails or undoes the link.
	Linked(ctx context.Context, ws *Workspace, ref DirectoryReference) bool
	// Unlinked ends the folder's look and removes its report.
	Unlinked(workspaceID, linkID string)
}

// SetLinkedFolderLooks wires the look a door's link may start.
func (h *HTTPHandler) SetLinkedFolderLooks(looks LinkedFolderLooks) {
	if h != nil {
		h.linkedFolderLooks = looks
	}
}

// willLookLinked is the preview's look flag for this workspace.
func (h *HTTPHandler) willLookLinked(r *http.Request, ws *Workspace) bool {
	return h.linkedFolderLooks != nil && ws != nil && h.linkedFolderLooks.WillLook(r.Context(), ws)
}

func (h *HTTPHandler) refreshFilesystemConnections(before, after *Workspace) {
	if h.filesystemConnections == nil || before == nil || after == nil {
		return
	}
	if err := h.filesystemConnections.RefreshFilesystemConnections(before, after); err != nil {
		// The record already says what agents may reach, and the next turn
		// resolves from it.
		logger.Warn("Could not refresh file connections after a link change", logger.Fields{"workspace_id": after.ID, "error": err.Error()})
	}
}

// ownFolder is the workspace's own folder, or "" when it is not known.
func (h *HTTPHandler) ownFolder(workspaceID string) string {
	if h.folderResolver == nil {
		return ""
	}
	path, err := h.folderResolver.GetFolderPath(workspaceID)
	if err != nil || !filepath.IsAbs(path) {
		return ""
	}
	return path
}

var errFolderAlreadyLinked = errors.New("folder already linked")

// folderAccessAllowed is the check a request for write access must pass beyond
// naming a folder: it came from Ori's own page.
func (h *HTTPHandler) folderAccessAllowed(r *http.Request) bool {
	return h.typedFolderPaths != nil && h.typedFolderPaths.Allow(r) == nil
}

// narrowedElsewhere lists the folders other workspaces keep narrowed. It fails
// rather than guess: an unreadable workspace could be the one that matters.
func (h *HTTPHandler) narrowedElsewhere(workspaceID string) ([]restrictedFolder, error) {
	type catalog interface {
		List() ([]string, error)
	}
	var source catalog = h.store
	read := h.store.Get
	if folders, ok := h.folderWorkspaceResolver.(catalog); ok {
		source, read = folders, h.folderWorkspaceResolver.GetFolderWorkspace
	}
	ids, err := source.List()
	if err != nil {
		return nil, err
	}
	var out []restrictedFolder
	for _, id := range ids {
		if id == workspaceID {
			continue
		}
		ws, err := read(id)
		if err != nil || ws == nil {
			return nil, fmt.Errorf("workspace %s could not be read: %w", id, err)
		}
		if ws.Status == StatusTrashed || ws.Status == StatusMissing {
			continue
		}
		out = append(out, restrictedFolders(ws, false, "")...)
	}
	return out, nil
}

// folderWriteRefusal says why agents may not be given folder, or nil. ws is the
// workspace as the current update sees it; linkID is the link being moved, which
// is no restriction on itself, or "".
func (h *HTTPHandler) folderWriteRefusal(ws *Workspace, folder, linkID string, elsewhere []restrictedFolder) *LinkedFolderRefusal {
	if !h.validMutationFolder(folder) {
		reason := "Ori does not let agents change that folder."
		if h.typedFolderPaths != nil {
			if _, err := h.typedFolderPaths.Check(folder); err != nil {
				reason = strings.TrimSuffix(err.Error(), " Choose a different folder.")
			}
		}
		return &LinkedFolderRefusal{Code: LinkedFolderRefusedProtected, Reason: reason}
	}
	if refusal := refusalForOverlap(folder, restrictedFolders(ws, true, linkID)); refusal != nil {
		return refusal
	}
	return refusalForOverlap(folder, elsewhere)
}

// linkedFolderNote is the sentence shown after a link, or "" when the link is
// exactly what was asked for.
func linkedFolderNote(name string, refusal *LinkedFolderRefusal, access string) string {
	switch {
	case refusal != nil:
		return strings.TrimSpace(fmt.Sprintf("Linked %s as read-only. %s", name, refusal.Reason))
	case access != LinkedFolderWrite:
		return fmt.Sprintf("Linked %s. No agent here has file tools yet, so none can change it.", name)
	}
	return ""
}

// linkFolderForWriting links dir so agents can change it, or read-only with the
// reason when its access was narrowed on purpose. The link and its access are
// one update: either both are saved or neither is.
func (h *HTTPHandler) linkFolderForWriting(w http.ResponseWriter, r *http.Request, req CreateDirectoryRequest, dir DirectoryReference) (*Workspace, string, bool) {
	// Only a folder chosen in Ori can carry write access: the selection was
	// issued by the picker for this workspace, not spelled out by a caller.
	if strings.TrimSpace(req.SelectionToken) == "" || !h.folderAccessAllowed(r) {
		orihttp.Forbidden(w, "Choose the folder in Ori to let agents change it.")
		return nil, "", false
	}
	resolved, err := filepath.EvalSymlinks(dir.Path)
	if err != nil {
		orihttp.BadRequest(w, "That folder could not be found. Nothing was linked.")
		return nil, "", false
	}
	if info, err := os.Stat(resolved); err != nil || !info.IsDir() { // #nosec G304 G703 -- the folder a person chose; only inspected
		orihttp.BadRequest(w, "That is not a folder Ori can open. Nothing was linked.")
		return nil, "", false
	}
	// The link names the folder itself, so a link that later points somewhere
	// else cannot carry this access with it.
	dir.Path = filepath.Clean(resolved)
	elsewhere, err := h.narrowedElsewhere(dir.WorkspaceID)
	if err != nil {
		logger.Error("Could not check folder access before linking", logger.Fields{"workspace_id": dir.WorkspaceID, "error": err.Error()})
		orihttp.ServiceUnavailable(w, "Ori could not check who else uses that folder. Nothing was linked.")
		return nil, "", false
	}

	var refusal *LinkedFolderRefusal
	var before, linked *Workspace
	var duplicate DirectoryReference
	err = h.store.Update(dir.WorkspaceID, func(current *Workspace) error {
		before = &Workspace{ID: current.ID, MCPBindings: current.GetMCPBindings()}
		linked = current
		refusal = h.folderWriteRefusal(current, dir.Path, "", elsewhere)
		for _, ref := range current.DirectoryReferences {
			if strings.TrimSpace(ref.Purpose) != "" || !folderContains(ref.Path, dir.Path) || !folderContains(dir.Path, ref.Path) {
				continue
			}
			// Linking the anchored or a Filing folder again is allowed and
			// read-only; an ordinary second link to one folder is not.
			if refusal == nil || refusal.Code == LinkedFolderRefusedLinked {
				duplicate = ref
				return errFolderAlreadyLinked
			}
		}
		if refusal != nil {
			return current.AddDirectoryReference(dir)
		}
		var err error
		refusal, err = current.linkFolderForWriting(dir)
		return err
	})
	if errors.Is(err, errFolderAlreadyLinked) {
		message := fmt.Sprintf("%s is already linked here.", duplicate.Name)
		if !linked.connectionsChangeFolder(duplicate.Path, func(MCPBinding) bool { return true }) {
			message = fmt.Sprintf("%s is already linked read-only. Unlink it first, then link it again to let agents change it.", duplicate.Name)
		}
		orihttp.Conflict(w, message)
		return nil, "", false
	}
	if err != nil {
		orihttp.InternalError(w, fmt.Sprintf("That folder could not be linked. Nothing was linked: %v", err))
		return nil, "", false
	}
	h.refreshFilesystemConnections(before, linked)
	access := LinkedFolderRead
	if linked.AgentsCanChangeFolder(dir.Path) {
		access = LinkedFolderWrite
	}
	return linked, linkedFolderNote(dir.Name, refusal, access), true
}

// relinkWritableFolder follows a link agents can change to the folder's new
// place. The new place passes the same checks as a new link, or the link stays
// and becomes read-only.
func (h *HTTPHandler) relinkWritableFolder(w http.ResponseWriter, r *http.Request, workspaceID string, dir DirectoryReference) (*Workspace, string, bool) {
	resolved, err := filepath.EvalSymlinks(dir.Path)
	if err != nil {
		orihttp.BadRequest(w, "That folder could not be found. The link was not changed.")
		return nil, "", false
	}
	elsewhere, err := h.narrowedElsewhere(workspaceID)
	if err != nil {
		orihttp.ServiceUnavailable(w, "Ori could not check who else uses that folder. The link was not changed.")
		return nil, "", false
	}
	var refusal *LinkedFolderRefusal
	var before, moved *Workspace
	err = h.store.Update(workspaceID, func(current *Workspace) error {
		before = &Workspace{ID: current.ID, MCPBindings: current.GetMCPBindings()}
		moved = current
		folder := filepath.Clean(resolved)
		if h.folderAccessAllowed(r) {
			refusal = h.folderWriteRefusal(current, folder, dir.ID, elsewhere)
		} else {
			refusal = &LinkedFolderRefusal{Code: LinkedFolderRefusedProtected, Reason: "Choose the folder in Ori to let agents change it."}
		}
		if refusal != nil {
			current.dropLinkedFolderGrant(dir.ID)
			return current.UpdateDirectoryReference(dir)
		}
		dir.Path = folder
		if err := current.UpdateDirectoryReference(dir); err != nil {
			return err
		}
		return current.moveLinkedFolderGrant(dir.ID, folder)
	})
	if err != nil {
		orihttp.BadRequest(w, fmt.Sprintf("Failed to update directory: %v", err))
		return nil, "", false
	}
	h.refreshFilesystemConnections(before, moved)
	note := ""
	if refusal != nil {
		note = linkedFolderNote(dir.Name, refusal, LinkedFolderRead)
	}
	return moved, note, true
}
