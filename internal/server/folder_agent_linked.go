package server

// The host's side of a linked folder's look (link-folder-look): who the lead
// of an ordinary workspace is, where a linked folder is and whether it is
// still the folder that was linked, and the hook the two doors' link calls.

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// linkedLookWorkspace is the owner's active, ordinary workspace, or nil.
func (b *ServerBuilder) linkedLookWorkspace(owner, workspaceID string) *workspace.Workspace {
	if b == nil || b.workspaceStore == nil || b.sessionHandler == nil || owner == "" || workspaceID == "" {
		return nil
	}
	ws, err := b.workspaceStore.Get(workspaceID)
	if err != nil || ws == nil || ws.ID != workspaceID || sessionhttp.LinkedLookOwner(ws) != owner {
		return nil
	}
	if status := ws.GetStatus(); (status != "" && status != workspace.StatusActive) || !b.sessionHandler.OrdinaryWorkspace(ws) {
		return nil
	}
	return ws
}

// linkedLookLead is the lead of the owner's ordinary workspace: the entry
// agent drawn as its Commander, and one unique instance of it.
func (b *ServerBuilder) linkedLookLead(owner, workspaceID string) (string, string, bool) {
	ws := b.linkedLookWorkspace(owner, workspaceID)
	if ws == nil {
		return "", "", false
	}
	lead := strings.TrimSpace(ws.EntryAgentName())
	if lead == "" {
		return "", "", false
	}
	if instance, ok := ws.FindUniqueAgentInstance(lead, ""); !ok || instance == nil || instance.Name != lead {
		return "", "", false
	}
	return lead, ws.Name, true
}

// linkedLookFolder resolves a folder linked to the owner's ordinary workspace:
// an ordinary reference (no purpose), never the anchor or a second link to the
// anchored folder. The witness is the folder's physical identity, read without
// following a symlink; "" when nothing, or not a folder, is at its place.
func (b *ServerBuilder) linkedLookFolder(owner, workspaceID, link string) (string, string, bool) {
	ws := b.linkedLookWorkspace(owner, workspaceID)
	if ws == nil {
		return "", "", false
	}
	ref, err := ws.GetDirectoryReference(link)
	if err != nil || ref == nil || ref.ID != link || strings.TrimSpace(ref.Purpose) != "" || !filepath.IsAbs(ref.Path) {
		return "", "", false
	}
	if anchorID := ws.AnchorDirectoryReferenceID(); anchorID != "" {
		if ref.ID == anchorID {
			return "", "", false
		}
		if anchor, err := ws.GetDirectoryReference(anchorID); err == nil && anchor != nil && workspace.SameFolder(anchor.Path, ref.Path) {
			return "", "", false
		}
	}
	info, err := os.Lstat(ref.Path) // #nosec G304 G703 -- a folder the owner linked; only its identity is read
	if err != nil || !info.IsDir() {
		return ref.Path, "", true
	}
	return ref.Path, directoryid.Witness(info), true
}

// linkedLookLinks lists, in link order, the links of the owner's ordinary
// workspace a hire or the Map's Look around may give a look
// (hire-starts-look): those linkedLookFolder resolves, minus a folder inside
// the workspace's own folder and a folder Filing holds. Whether each has had
// a look, and is found on disk, is the folder agent's to check.
func (b *ServerBuilder) linkedLookLinks(owner, workspaceID string) []string {
	ws := b.linkedLookWorkspace(owner, workspaceID)
	if ws == nil {
		return nil
	}
	ownFolder := ""
	if b.workspaceFileStore != nil {
		if path, err := b.workspaceFileStore.GetFolderPath(workspaceID); err == nil && filepath.IsAbs(path) {
			ownFolder = path
		}
	}
	var out []string
	for _, ref := range slices.Clone(ws.DirectoryReferences) {
		if _, _, ok := b.linkedLookFolder(owner, workspaceID, ref.ID); !ok {
			continue
		}
		if ws.ViewLinkedFolder(ref, ownFolder).Internal || ws.FilingHoldsFolder(ref.Path) {
			continue
		}
		out = append(out, ref.ID)
	}
	return out
}

// folderAgentLinkedLooks is the hook the workspace handler calls when a door
// links a folder, and when any folder is unlinked.
type folderAgentLinkedLooks struct{ builder *ServerBuilder }

func (l folderAgentLinkedLooks) WillLook(_ context.Context, ws *workspace.Workspace) bool {
	service := l.builder.folderAgentService
	return service != nil && ws != nil && service.WillLookLinked(sessionhttp.LinkedLookOwner(ws), ws.ID)
}

func (l folderAgentLinkedLooks) Linked(ctx context.Context, ws *workspace.Workspace, ref workspace.DirectoryReference) bool {
	service := l.builder.folderAgentService
	if service == nil || ws == nil {
		return false
	}
	// The look outlives the request that linked the folder.
	started, err := service.StartLinked(context.WithoutCancel(ctx), sessionhttp.LinkedLookOwner(ws), ws.ID, ref.ID)
	if err != nil {
		logger.Warn("Could not start the look at a linked folder", logger.Fields{"workspace_id": ws.ID, "error": err.Error()})
	}
	return started
}

func (l folderAgentLinkedLooks) Unlinked(workspaceID, linkID string) {
	if service := l.builder.folderAgentService; service != nil {
		service.Unlinked(workspaceID, linkID)
	}
}
