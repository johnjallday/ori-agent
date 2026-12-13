package sessionhttp

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/filejanitor"
	"github.com/johnjallday/ori-agent/internal/folderpath"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

var everydayKeys = [...]string{"documents", "downloads", "desktop"}

const everydayRootKey = "everyday_folder_identity"

type everydayFolder struct {
	Key         string `json:"key"`
	Path        string `json:"path,omitempty"`
	Problem     string `json:"problem,omitempty"`
	Review      string `json:"review,omitempty"`
	WorkspaceID string `json:"workspace_id,omitempty"`
	Manager     string `json:"manager,omitempty"`
	identity    string
}

type everydayRequest struct {
	HQ     string `json:"hq"`
	Action string `json:"action"`
}

func (h *Handler) HandleEverydayFolders(w http.ResponseWriter, r *http.Request, owner string) {
	var req everydayRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF || req.HQ == "" || req.Action != "review" {
		_ = orihttp.RespondBadRequest(w, "Review the everyday folders again.")
		return
	}
	if h.workspaceStore == nil || h.folderManager.EverydayHQ(r.Context(), owner) != req.HQ {
		_ = orihttp.RespondForbidden(w, "Open Quick setup with your active Personal HQ.")
		return
	}
	rows := h.everydayFolders(r.Context(), owner, req.HQ, "")
	orihttp.WriteJSON(w, map[string]any{"folders": rows})
}

// Resolve all three even for a single selection: a redirected Desktop can
// now be the very same directory as Downloads. A review is a comparison
// witness, never a path, a grant, or authority to choose another folder.
func (h *Handler) everydayFolders(ctx context.Context, owner, hq, ignoreID string) []everydayFolder {
	guards := filejanitor.DefaultRootGuards()
	guards.WorkspaceRoot = h.workspaceStore.BasePath()
	if h.workspaceRootResolver != nil {
		guards.ExtraForbidden = []string{h.workspaceRootResolver()}
	}
	rows := make([]everydayFolder, len(everydayKeys))
	counts := make(map[string]int)
	for i, key := range everydayKeys {
		row := &rows[i]
		row.Key = key
		path, err := h.folderManager.EverydayRoot(key)
		if err != nil || !filepath.IsAbs(path) {
			row.Problem = "Not available on this computer."
			continue
		}
		checked, err := folderpath.Check(path, guards)
		if err != nil || checked.Path != path {
			row.Problem = "This location isn’t safe to connect."
			continue
		}
		row.Path = path
		row.identity = directoryid.At(path)
		counts[row.identity]++
	}
	for i := range rows {
		row := &rows[i]
		if row.Problem != "" {
			continue
		}
		if row.identity == "" || counts[row.identity] != 1 {
			row.Problem = "Couldn’t verify a distinct folder."
			continue
		}
		row.Problem = h.checkEverydayOwner(row, owner, ignoreID)
		if row.Problem == "" && row.WorkspaceID == "" {
			row.Review = fmt.Sprintf("%x", sha256.Sum256([]byte(owner+"\x00"+hq+"\x00"+row.Key+"\x00"+row.Path+"\x00"+row.identity)))
		}
	}
	return rows
}

func (h *Handler) checkEverydayOwner(row *everydayFolder, owner, ignoreID string) string {
	const conflict = "Couldn’t verify who owns this folder. Check its workspace."
	for _, root := range []string{h.workspaceStore.BasePath(), h.createWorkspaceLocation("")} {
		if root != "" {
			normalized, err := normalizeImportPath(root)
			if err != nil || filejanitor.RootsOverlap(row.Path, normalized) {
				return "This location overlaps the Workspace Directory."
			}
		}
	}
	// Unlike the ordinary chooser, never open a portable file for its name.
	if _, err := os.Lstat(filepath.Join(row.Path, workspace.WorkspaceConfigFile)); !os.IsNotExist(err) { // #nosec G304 G703 -- fixed marker under a host-resolved known folder; metadata only
		return "This location may already contain a workspace. Check it before importing."
	}
	id, err := projectconnection.UniqueFolderOwner(h.workspaceStore, row.Path, ignoreID)
	if err != nil {
		return conflict
	}
	primary, ok := h.anchorStore().(projectconnection.FolderOwnerStore)
	if !ok {
		return conflict
	}
	live, err := projectconnection.UniqueFolderOwner(primary, row.Path, ignoreID)
	if err != nil || live != id {
		return conflict
	}
	if id == "" {
		return ""
	}
	var reference string
	for _, store := range []projectconnection.FolderOwnerStore{primary, h.workspaceStore} {
		ws, err := store.Get(id)
		if err != nil || ws == nil || LinkedLookOwner(ws) != owner || !h.OrdinaryWorkspace(ws) || ws.ParentID != "" || (ws.Status != "" && ws.Status != workspace.StatusActive) {
			return conflict
		}
		ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID())
		if err != nil || ref == nil || ref.ID == "" || ref.Purpose != "" || ref.WorkspaceID != id || directoryid.At(ref.Path) != row.identity || (reference != "" && reference != ref.ID) {
			return conflict
		}
		if proof, exists := ws.SharedData[everydayRootKey]; exists && proof != row.identity {
			return "The original folder changed. Check the workspace before reconnecting."
		}
		reference = ref.ID
	}
	ws, err := primary.Get(id)
	if err != nil || ws == nil {
		return conflict
	}
	row.WorkspaceID, row.Manager = id, ws.EntryAgentName()
	return ""
}
