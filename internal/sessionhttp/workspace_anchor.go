package sessionhttp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/knownfolder"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// anchorPathError is also the read-only chooser check contract. A duplicate
// names the existing workspace so clients can offer Open it instead of Create.
type anchorPathError struct {
	Code      string                         `json:"code"`
	Message   string                         `json:"error"`
	Duplicate *projectconnection.FolderOwner `json:"duplicate,omitempty"`
	Path      string                         `json:"normalized_path,omitempty"`
	status    int
}

func (e *anchorPathError) Error() string { return e.Message }

func anchorError(code, message string, status int) *anchorPathError {
	return &anchorPathError{Code: code, Message: message, status: status}
}

func respondAnchorError(w http.ResponseWriter, err *anchorPathError) {
	_ = orihttp.RespondJSON(w, err.status, err)
}

func (h *Handler) handleWorkspaceAnchorCheck(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}
	query := r.URL.Query()
	input := query.Get("path")
	if query.Has("known") {
		if query.Get("known") != "documents" || query.Has("path") {
			respondAnchorError(w, anchorError("anchor_invalid_choice", "Choose Documents or select a folder.", http.StatusBadRequest))
			return
		}
		home, _ := os.UserHomeDir()
		resolved, err := knownfolder.ResolveForAnchor(home, "documents")
		if err != nil {
			respondAnchorError(w, anchorError("anchor_documents_unavailable", "Documents could not be located. Choose another folder or cancel.", http.StatusNotFound))
			return
		}
		input = resolved
	}
	path, err := h.validateAnchorPath(input, "")
	if err != nil {
		if query.Has("known") && err.Code == "anchor_already_owned" {
			err.Path = input
		}
		respondAnchorError(w, err)
		return
	}
	orihttp.WriteJSON(w, map[string]any{"success": true, "normalized_path": path, "related_workspace": h.parentAnchorOwner(path)})
}

// Nested anchors are allowed. The chooser offers the closest parent workspace
// as a non-blocking alternative, never treats its grant as inherited authority.
func (h *Handler) parentAnchorOwner(path string) *projectconnection.FolderOwner {
	ids, err := h.workspaceStore.List()
	if err != nil {
		return nil
	}
	var owner *projectconnection.FolderOwner
	closest := 0
	for _, id := range ids {
		ws, err := h.workspaceStore.Get(id)
		if err != nil || !ws.IsAnchored() {
			continue
		}
		ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID())
		if err != nil || ref.Path == path || len(ref.Path) <= closest {
			continue
		}
		if _, inside := rewriteWorkspaceContentPath(path, ref.Path, ref.Path); inside {
			closest = len(ref.Path)
			owner = &projectconnection.FolderOwner{WorkspaceID: ws.ID, Name: ws.Name, Slug: ws.FolderSlug}
		}
	}
	return owner
}

// insideSecondBrainProjects reports whether path is a project folder in the
// second brain Ori keeps in the Workspace Directory. That folder holds the
// user's notes rather than a managed workspace, so its projects can anchor a
// workspace like any folder elsewhere. Only Projects qualifies: Inbox and Daily
// are Ori's to write, and the second brain itself is not a project. A folder
// set up under the older name counts too.
func insideSecondBrainProjects(path, root string) bool {
	for _, name := range config.SecondBrainFolderNames() {
		rel, err := filepath.Rel(filepath.Join(root, name, "Projects"), path)
		if err == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return true
		}
	}
	return false
}

func (h *Handler) validateAnchorPath(input, ignoreID string) (string, *anchorPathError) {
	return h.checkAnchorPath(input, ignoreID, true)
}

func (h *Handler) checkAnchorPath(input, ignoreID string, readIdentity bool) (string, *anchorPathError) {
	input = strings.TrimSpace(input)
	if input == "~" || strings.HasPrefix(input, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", anchorError("anchor_invalid_path", "The home folder could not be resolved.", http.StatusBadRequest)
		}
		input = filepath.Join(home, strings.TrimPrefix(strings.TrimPrefix(input, "~"), "/"))
	}
	abs, err := filepath.Abs(input)
	if err != nil || strings.TrimSpace(input) == "" {
		return "", anchorError("anchor_invalid_path", "Choose an existing directory for the anchor.", http.StatusBadRequest)
	}
	info, err := os.Stat(abs) // #nosec G703 -- user-selected local folder is inspected, never written here.
	if err != nil || !info.IsDir() {
		return "", anchorError("anchor_not_directory", "The anchor folder does not exist, is inaccessible, or is not a directory.", http.StatusBadRequest)
	}
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil || filepath.Clean(resolved) != filepath.Clean(abs) {
		return "", anchorError("anchor_symlink", "Choose the actual folder, not a symlink, as the anchor.", http.StatusBadRequest)
	}
	path, err := normalizeImportPath(abs)
	if err != nil {
		return "", anchorError("anchor_invalid_path", "The anchor path could not be normalized.", http.StatusBadRequest)
	}
	if h.workspaceStore == nil {
		return "", anchorError("anchor_unavailable", "Workspace storage is unavailable; no anchored workspace was created.", http.StatusServiceUnavailable)
	}
	roots := []string{h.workspaceStore.BasePath()}
	if h.workspaceRootResolver != nil {
		roots = append(roots, h.workspaceRootResolver())
	}
	for _, root := range roots {
		if strings.TrimSpace(root) == "" {
			continue
		}
		normalized, normalizeErr := normalizeImportPath(root)
		if normalizeErr != nil {
			return "", anchorError("anchor_unavailable", "The Workspace Directory could not be checked.", http.StatusServiceUnavailable)
		}
		if _, inside := rewriteWorkspaceContentPath(path, normalized, normalized); inside && !insideSecondBrainProjects(path, normalized) {
			return "", anchorError("anchor_inside_workspace_root", "Choose a folder outside the Workspace Directory; folders inside it are managed workspaces.", http.StatusBadRequest)
		}
	}
	configPath := filepath.Join(path, agentworkspace.WorkspaceConfigFile)
	if info, statErr := os.Lstat(configPath); statErr == nil { // #nosec G703 -- normalized user-selected directory plus a fixed filename; inspect identity only, no writes.
		// A link-only hire has no permission to open even a regular file.
		if !readIdentity || !info.Mode().IsRegular() {
			return "", anchorError("anchor_contains_workspace", "This folder already contains workspace.json. Use Import Folder instead.", http.StatusConflict)
		}
		var existing struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		}
		// Read identity only, never import or execute portable state.
		if data, readErr := os.ReadFile(configPath); readErr == nil { // #nosec G304 G703 -- selected local workspace.json, identity only.
			_ = json.Unmarshal(data, &existing)
		}
		message := "This folder already contains workspace.json. Use Import Folder instead."
		if existing.Name != "" {
			message = fmt.Sprintf("This folder contains workspace %q. Use Import Folder instead.", existing.Name)
		}
		conflict := anchorError("anchor_contains_workspace", message, http.StatusConflict)
		if existing.ID != "" {
			conflict.Duplicate = &projectconnection.FolderOwner{WorkspaceID: existing.ID, Name: existing.Name}
		}
		return "", conflict
	} else if !os.IsNotExist(statErr) {
		return "", anchorError("anchor_unavailable", "The folder's workspace identity could not be checked.", http.StatusServiceUnavailable)
	}
	owner, err := projectconnection.FindFolderOwner(h.workspaceStore, path, ignoreID)
	if err != nil {
		return "", anchorError("anchor_unavailable", "Folder ownership could not be checked. Try again before creating.", http.StatusServiceUnavailable)
	}
	if owner != nil {
		conflict := anchorError("anchor_already_owned", fmt.Sprintf("This folder already belongs to the workspace %q.", owner.Name), http.StatusConflict)
		conflict.Duplicate = owner
		return "", conflict
	}
	return path, nil
}

// plannedAnchorSidecarPath is disclosure only; creation still resolves and
// validates the real destination through FileStore before any folder write.
func (h *Handler) plannedAnchorSidecarPath(req createWorkspaceRequest) string {
	if h.workspaceStore == nil {
		return ""
	}
	root := h.workspaceStore.BasePath()
	if h.workspaceRootResolver != nil && strings.TrimSpace(h.workspaceRootResolver()) != "" {
		root = h.workspaceRootResolver()
	}
	if req.ParentID != "" {
		parent, err := h.workspaceStore.GetFolderPath(req.ParentID)
		if err != nil {
			return ""
		}
		root = filepath.Join(parent, agentworkspace.SubWorkspacesDir)
	}
	return filepath.Join(root, agentworkspace.Slugify(firstNonEmptyString(req.FolderSlug, req.Name)))
}

// Serialize the final owner check and durable anchor write with all existing
// project attaches. A second concurrent create must see the first one's anchor.
func (h *Handler) saveAnchoredWorkspaceFolder(ctx context.Context, req createWorkspaceRequest, ws *agentworkspace.Workspace, location string) *anchorPathError {
	unlock := projectconnection.LockAttachCommit()
	defer unlock()
	path := req.AnchorPath
	if op := creationOperationFrom(ctx); op != nil && op.manager != nil && managerRootDigest(path) != op.manager.rootDigest {
		return anchorError("folder_review_changed", "The selected folder changed. Choose it again.", http.StatusConflict)
	}
	if check, ok := ctx.Value(desktopAnchorCheck{}).(func() bool); ok && !check() {
		return anchorError("folder_review_changed", "Desktop changed. Review the folder again.", http.StatusConflict)
	}
	if req.FolderSelection != "" {
		root, err := h.folderSearch.ReviewedRoot(ctx, ws.OwnerUserID, req.FolderSelection)
		if err != nil || root != path {
			return anchorError("folder_review_changed", "The selected folder changed. Choose it again.", http.StatusConflict)
		}
	}
	if _, err := h.validateCreationAnchor(ctx, path, ws.ID); err != nil {
		return err
	}
	var err error
	if location != "" && !workspacePathsEqual(location, h.workspaceStore.BasePath()) {
		err = h.workspaceStore.SaveAt(ws, location)
	} else {
		err = h.workspaceStore.Save(ws)
	}
	if err != nil {
		return anchorError("anchor_sidecar_failed", "Ori could not create the sidecar folder: "+err.Error(), http.StatusConflict)
	}
	return nil
}

// Home already resolves each anchor for artwork or the Downloads mailroom.
// Reuse that check rather than opening a Quick setup review on every visit.
func (h *Handler) projectHomeAnchor(out *session.Workspace, ws *agentworkspace.Workspace) {
	id := ws.AnchorDirectoryReferenceID()
	if id == "" || ws.Kind == "group" {
		return
	}
	ref, err := ws.GetDirectoryReference(id)
	if err != nil || ref == nil || ref.WorkspaceID != ws.ID || ref.Purpose != "" {
		return
	}
	var ready string
	if ws.SharedData[everydayRootKey] != nil {
		// Neither Quick setup nor a first look opts into mailroom polling.
		out.EverydayFolder = h.knownAnchorKind(ws, ref)
		if ws.SharedData[agentworkspace.EverydayVacancyKey] == nil && ws.EntryAgentName() != "" {
			ready = out.EverydayFolder
		}
		out.QuickSetupOpenRole = out.EverydayFolder == "" && h.openPlaceRole(ws, userprofile.LocalUserID)
		out.QuickSetupLooksHQ = h.looksHQ(ws)
	} else {
		// Already-connected folders have no role to fill in Quick setup.
		switch h.folderManager.KnownRootPolicy(ref.Path) {
		case folderlook.RootDownloads:
			out.DownloadsDirectoryID = id
			ready = "downloads"
		case folderlook.RootDocuments:
			ready = "documents"
		case folderlook.RootDesktop:
			ready = "desktop"
		}
	}
	if ready != "" && ws.ParentID == "" && (ws.Status == "" || ws.Status == agentworkspace.StatusActive) &&
		LinkedLookOwner(ws) == userprofile.LocalUserID && h.OrdinaryWorkspace(ws) {
		out.QuickSetupReadyFolder = ready
		if out.EverydayFolder != "" {
			if lead, ok := ws.FindUniqueAgentInstance(ws.EntryAgentName(), ""); ok && lead.EntryPoint {
				out.QuickSetupManagerID = lead.ID
			}
		}
	}
}

// Folder presentation is a local read-only projection, never portable state.
// Linked folders are probed for existence only; a missing external folder is
// never recreated.
func (h *Handler) addWorkspaceFolderPresentation(payload map[string]any, ws *session.Workspace) {
	if home, err := os.UserHomeDir(); err == nil {
		payload["home_directory"] = home
	}
	ownFolder := ""
	var full *agentworkspace.Workspace
	if h.workspaceStore != nil {
		if path, err := h.workspaceStore.GetFolderPath(ws.ID); err == nil {
			payload["sidecar_path"] = path
			ownFolder = path
		}
		if stored, err := h.workspaceStore.Get(ws.ID); err == nil {
			full = stored
		}
	}
	id := workspaceAnchorDirectoryID(ws)
	var refs []map[string]any
	if full == nil && id == "" || json.Unmarshal(ws.DirectoryReferencesJSON, &refs) != nil {
		return
	}
	for _, ref := range refs {
		delete(ref, "downloads")
		delete(ref, "desktop")
		delete(ref, "desktop_manual")
		delete(ref, "overview_room")
	}
	if full != nil {
		// What agents can do in a linked folder, and whether it is there. A
		// folder the record of access does not know is left unmarked.
		preview := full.PreviewLinkedFolder()
		// The Link a folder dialog says the lead looks around first only where
		// a look will start (link-folder-look PRD 3).
		preview.Look = h.folderManager != nil && h.folderManager.WillLookLinked(LinkedLookOwner(full), full.ID)
		payload["link_access"] = preview
		// Which linked folders have had no look: a hire would look at them, or
		// the Map offers Look around (hire-starts-look).
		h.addLinkedLookOffer(payload, full)
		drawn := h.foldersDrawnOnMap(full)
		for _, ref := range refs {
			refID, _ := ref["id"].(string)
			stored, err := full.GetDirectoryReference(refID)
			if err != nil {
				continue
			}
			view := full.ViewLinkedFolder(*stored, ownFolder)
			if !view.Internal && !view.Missing && stored.ID != "" && stored.WorkspaceID == full.ID && stored.Purpose == "" {
				if refID == id && stored.Path == ref["path"] {
					if kind, lead := h.overviewAnchor(full, stored); kind != "" {
						ref["overview_room"] = map[string]string{"kind": kind, "manager": lead}
					}
				}
				switch h.folderManager.KnownRootPolicy(stored.Path) {
				case folderlook.RootDownloads:
					// The workspace's mailroom also polls on a directory hint.
					if refID != id || full.SharedData[everydayRootKey] == nil {
						ref["downloads"] = true
					}
				case folderlook.RootDesktop:
					ref["desktop"] = true
					if refID == id && full.SharedData[everydayRootKey] != nil {
						ref["desktop_manual"] = true
					}
				}
			}
			ref["access"], ref["missing"], ref["internal"] = view.Access, view.Missing, view.Internal
			for _, path := range drawn {
				if agentworkspace.SameFolder(path, stored.Path) {
					// The map already draws it as a workspace of its own.
					ref["on_map"] = true
					break
				}
			}
		}
	}
	for _, ref := range refs {
		if id == "" {
			break
		}
		if ref["id"] != id {
			continue
		}
		path, _ := ref["path"].(string)
		info, err := os.Stat(path) // #nosec G703 -- persisted user-selected anchor, existence-only presentation; no writes.
		missing := err != nil || !info.IsDir()
		ref["missing"] = missing
		payload["anchor"] = map[string]any{"directory_reference_id": id, "path": path, "missing": missing}
		break
	}
	payload["directory_references"] = refs
}

// foldersDrawnOnMap lists the folders a group's map already draws as
// workspaces: its members' own and anchored folders and a Home's fed folders.
// A folder linked to the group itself that is one of them gets no second
// building.
func (h *Handler) foldersDrawnOnMap(ws *agentworkspace.Workspace) []string {
	if ws == nil || ws.Kind != "group" || h.workspaceStore == nil {
		return nil
	}
	var paths []string
	for _, folder := range ws.AdoptedFolders() {
		if folder.Kind == agentworkspace.AdoptedLibraryRoot {
			paths = append(paths, folder.Path)
		}
	}
	ids, err := h.workspaceStore.List()
	if err != nil {
		return paths
	}
	for _, id := range ids {
		member, err := h.workspaceStore.Get(id)
		if err != nil || member == nil || member.ParentID != ws.ID || member.Status == agentworkspace.StatusTrashed {
			continue
		}
		if ref, err := member.GetDirectoryReference(member.AnchorDirectoryReferenceID()); err == nil && ref.Path != "" {
			paths = append(paths, ref.Path)
		}
		// A member without an anchor is drawn from its own workspace folder.
		if own, err := h.workspaceStore.GetFolderPath(member.ID); err == nil && own != "" {
			paths = append(paths, own)
		}
	}
	return paths
}

func workspaceAnchorDirectoryID(ws *session.Workspace) string {
	if ws == nil {
		return ""
	}
	return agentworkspace.AnchorIDFromSharedData(ws.SharedData)
}

// setWorkspaceAnchorDirectoryID is used only when explicitly creating an
// anchored workspace. Legacy workspaces must never acquire an anchor by inference.
func setWorkspaceAnchorDirectoryID(ws *session.Workspace, id string) {
	if ws == nil || strings.TrimSpace(id) == "" {
		return
	}
	if ws.SharedData == nil {
		ws.SharedData = make(map[string]any)
	}
	ws.SharedData[agentworkspace.AnchorDirectoryReferenceIDKey] = strings.TrimSpace(id)
	setWorkspacePrimaryDirectoryID(ws, id)
}
