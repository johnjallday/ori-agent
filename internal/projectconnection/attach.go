package projectconnection

import (
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The attach functions below are run-independent: they know nothing about a
// setup journey run, its deterministic IDs, or its Home. The guided journey
// and the ordinary Create Workspace modal both call them, so a workspace
// attached from either path is recorded identically.

var (
	// ErrNoProjectEntry means the folder is readable but holds no direct-child
	// file with one of the blueprint's declared project-file extensions.
	ErrNoProjectEntry = errors.New("folder has no project file with a declared extension")
	// ErrFolderUnavailable means the selected folder is missing, is not a plain
	// directory, cannot be read, or holds more candidates than Ori reviews.
	ErrFolderUnavailable = errors.New("selected project folder is unavailable")
	// ErrEntryNotFound means a requested project file is not one of the scanned
	// candidates (or is not a bare file name).
	ErrEntryNotFound = errors.New("requested project file is not in the selected folder")
	// ErrProjectsSideBySide means the folder directly holds several project
	// folders of one app, side by side. Each is its own song,
	// and Ori does not yet give each its own workspace, so the folder is not
	// attached as one (plain-song-team R41).
	ErrProjectsSideBySide = errors.New("folder holds several project folders side by side")
)

// ExistingProjectScan is one bounded, no-follow read of a folder chosen with
// Ori's native picker.
type ExistingProjectScan struct {
	// Root is the absolute, cleaned folder path.
	Root string
	// Candidates are the direct-child regular files whose extension the
	// blueprint declares, sorted by name.
	Candidates []string
	// Digest binds the review to the folder and each file's identity and metadata.
	Digest string

	rootIdentity   string
	fileIdentities map[string]string // from the same stats as Digest, not a later name lookup
	// projectFolder says Root is itself the one project (ScanProjectFolder):
	// the attachment's entry is the folder it records, and nothing inside it
	// was or will be listed.
	projectFolder bool
}

// ProjectFolderSelector is a SelectionResolver whose selection may be one
// project folder itself, not a folder that holds a project: a song that sits
// beside others gets a workspace that holds only its own project.
type ProjectFolderSelector interface {
	SelectsProjectFolder(token string) bool
}

// ScanProjectFolder is ScanExistingProject for a selection that is itself one
// project folder the host table marks (a folder-format project): the folder is
// its own one candidate, bound by its identity as a file is. Only the folder's
// own metadata is read; it is never listed or read inside.
func ScanProjectFolder(selected string, declaration *projecttemplates.AttachExistingDeclaration) (ExistingProjectScan, error) {
	if declaration == nil || len(declaration.EntryExtensions) == 0 {
		return ExistingProjectScan{}, ErrFolderUnavailable
	}
	root, err := filepath.Abs(filepath.Clean(strings.TrimSpace(selected)))
	if err != nil || !filepath.IsAbs(root) {
		return ExistingProjectScan{}, ErrFolderUnavailable
	}
	info, err := os.Lstat(root) // #nosec G304 -- root came only from a reviewed library selection; metadata only
	if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.IsDir() || !folderdigest.IsProjectBundle(info.Name()) {
		return ExistingProjectScan{}, ErrFolderUnavailable
	}
	declared := false
	for _, extension := range declaration.EntryExtensions {
		declared = declared || strings.EqualFold(extension, filepath.Ext(info.Name()))
	}
	if !declared {
		return ExistingProjectScan{}, ErrNoProjectEntry
	}
	name, identity := info.Name(), directoryid.Witness(info)
	facts := []string{root, identity, info.ModTime().UTC().Format(time.RFC3339Nano), "project-folder", name,
		info.Mode().String(), strconv.FormatInt(info.Size(), 10)}
	return ExistingProjectScan{Root: root, Candidates: []string{name}, Digest: digestStrings(facts...),
		rootIdentity: identity, fileIdentities: map[string]string{name: identity}, projectFolder: true}, nil
}

// ScanExistingProject lists the project files a blueprint could attach from
// selected. It never follows a symlinked root or candidate and never reads
// file contents. A candidate is a regular file, or a project folder the host
// table recognizes (a format whose projects are folders), which is
// bound by its identity as a file is and never read inside.
func ScanExistingProject(selected string, declaration *projecttemplates.AttachExistingDeclaration) (ExistingProjectScan, error) {
	if declaration == nil || len(declaration.EntryExtensions) == 0 {
		return ExistingProjectScan{}, ErrFolderUnavailable
	}
	root, err := filepath.Abs(filepath.Clean(strings.TrimSpace(selected)))
	if err != nil || !filepath.IsAbs(root) {
		return ExistingProjectScan{}, ErrFolderUnavailable
	}
	info, err := os.Lstat(root) // #nosec G304 -- root came only from Ori's trusted native picker token
	if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return ExistingProjectScan{}, ErrFolderUnavailable
	}
	entries, err := os.ReadDir(root) // #nosec G304 -- exact no-follow picker root checked above
	if err != nil {
		return ExistingProjectScan{}, ErrFolderUnavailable
	}
	allowed := make(map[string]struct{}, len(declaration.EntryExtensions))
	for _, extension := range declaration.EntryExtensions {
		allowed[strings.ToLower(extension)] = struct{}{}
	}
	candidates := make([]string, 0)
	rootIdentity := directoryid.Witness(info)
	fileIdentities := make(map[string]string)
	facts := []string{root, rootIdentity, info.ModTime().UTC().Format(time.RFC3339Nano)}
	bundles := map[string]int{}
	for _, entry := range entries {
		if len(candidates) >= maxEntryCandidates {
			return ExistingProjectScan{}, ErrFolderUnavailable
		}
		if _, ok := allowed[strings.ToLower(filepath.Ext(entry.Name()))]; !ok {
			continue
		}
		entryInfo, statErr := os.Lstat(filepath.Join(root, entry.Name())) // #nosec G304 -- one direct child of the checked root
		if statErr != nil || entryInfo.Mode()&os.ModeSymlink != 0 {
			continue
		}
		bundle := entryInfo.IsDir() && folderdigest.IsProjectBundle(entry.Name())
		if !entryInfo.Mode().IsRegular() && !bundle {
			continue
		}
		if bundle {
			bundles[strings.ToLower(filepath.Ext(entry.Name()))]++
		}
		candidates = append(candidates, entry.Name())
		fileIdentities[entry.Name()] = directoryid.Witness(entryInfo)
		facts = append(facts, entry.Name(), fileIdentities[entry.Name()], entryInfo.Mode().String(), entryInfo.ModTime().UTC().Format(time.RFC3339Nano), strconv.FormatInt(entryInfo.Size(), 10))
	}
	sort.Strings(candidates)
	if len(candidates) == 0 {
		return ExistingProjectScan{}, ErrNoProjectEntry
	}
	for _, count := range bundles {
		if count > 1 {
			return ExistingProjectScan{}, ErrProjectsSideBySide
		}
	}
	return ExistingProjectScan{Root: root, Candidates: candidates, Digest: digestStrings(facts...), rootIdentity: rootIdentity, fileIdentities: fileIdentities}, nil
}

// SelectProjectEntry chooses the project file to attach. An empty request
// selects the only candidate; with several candidates it returns "" so the
// caller can ask the user, and a commit must still refuse an empty selection.
func SelectProjectEntry(requested string, candidates []string) (string, error) {
	if requested == "" {
		if len(candidates) == 1 {
			return candidates[0], nil
		}
		return "", nil
	}
	if filepath.Base(requested) != requested || strings.ContainsAny(requested, `/\\`) {
		return "", ErrEntryNotFound
	}
	for _, candidate := range candidates {
		if candidate == requested {
			return candidate, nil
		}
	}
	return "", ErrEntryNotFound
}

// FolderOwner names the workspace a folder already belongs to.
type FolderOwner struct {
	WorkspaceID string `json:"workspace_id"`
	Name        string `json:"name"`
	Slug        string `json:"slug,omitempty"`
}

// FolderOwnerStore is what FindFolderOwner reads: every workspace, and where
// each one's own folder is.
type FolderOwnerStore interface {
	List() ([]string, error)
	Get(string) (*workspace.Workspace, error)
	GetFolderPath(string) (string, error)
}

// folderImportKey is the shared_data record Import Folder writes on a
// workspace it adopted from an existing folder.
const folderImportKey = "folder_import"

// FindFolderOwner reports the live workspace, other than ignoreWorkspaceID,
// that selected already belongs to: a folder attached as a workspace's project
// (through the guided journey or the create modal), or a workspace's own
// folder, which is what Import Folder adopts. A workspace in the Trash, or one
// whose folder is missing, owns nothing: it is invisible everywhere else, so a
// refusal naming it would be a dead end. Restoring it re-checks its folders
// (FindRestoreFolderConflict). It returns nil when no workspace owns it, and an
// error when ownership cannot be verified, which callers must treat as a
// refusal rather than as "free".
func FindFolderOwner(store FolderOwnerStore, selected, ignoreWorkspaceID string) (*FolderOwner, error) {
	if store == nil {
		return nil, ErrUnavailable
	}
	selectedInfo, err := os.Stat(selected)
	if err != nil {
		return nil, ErrFolderUnavailable
	}
	ids, err := store.List()
	if err != nil {
		return nil, ErrUnavailable
	}
	for _, id := range ids {
		if id == ignoreWorkspaceID {
			continue
		}
		candidate, getErr := store.Get(id)
		if getErr != nil || candidate == nil || candidate.ID == ignoreWorkspaceID || !ownsFolders(candidate) {
			continue
		}
		for _, path := range claimedFolders(store, candidate, true) {
			if sameFolder(selectedInfo, path) {
				return &FolderOwner{WorkspaceID: candidate.ID, Name: candidate.Name, Slug: candidate.FolderSlug}, nil
			}
		}
	}
	return nil, nil
}

// UniqueFolderOwner is the stricter check for an automatic setup. A first
// match is not enough to reuse a workspace, and an unreadable record is not
// evidence that a folder is free. Never infer ownership from a display name.
func UniqueFolderOwner(store FolderOwnerStore, selected, ignoreID string) (string, error) {
	info, err := os.Stat(selected) // #nosec G304 G703 -- host-resolved known directory, identity only
	if err != nil || !info.IsDir() {
		return "", ErrFolderUnavailable
	}
	ids, err := store.List()
	if err != nil {
		return "", err
	}
	var owner string
	for _, id := range ids {
		if id == ignoreID {
			continue
		}
		ws, err := store.Get(id)
		if err != nil || ws == nil || ws.ID != id {
			return "", ErrUnavailable
		}
		if !ownsFolders(ws) {
			continue
		}
		if ws.IsAnchored() {
			if ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID()); err != nil || ref == nil || ref.Path == "" {
				return "", ErrUnavailable
			}
		}
		for _, path := range claimedFolders(store, ws, true) {
			if sameFolder(info, path) {
				if owner != "" && owner != id {
					return "", ErrUnavailable
				}
				owner = id
			}
		}
	}
	return owner, nil
}

// FindRestoreFolderConflict reports the live workspace that took one of a
// trashed workspace's project folders while it was in the Trash, so a restore
// can refuse instead of bringing back a second owner. The trashed workspace's
// own sidecar folder is not checked here; its slug check covers that. A
// recorded folder that no longer exists cannot be contested and is skipped.
func FindRestoreFolderConflict(store FolderOwnerStore, trashed *workspace.Workspace) (*FolderOwner, error) {
	if store == nil {
		return nil, ErrUnavailable
	}
	if trashed == nil {
		return nil, nil
	}
	for _, path := range claimedFolders(store, trashed, false) {
		if _, statErr := os.Stat(path); statErr != nil { // #nosec G304 -- a path Ori itself recorded for a workspace; only stat'ed
			continue
		}
		owner, err := FindFolderOwner(store, path, trashed.ID)
		if err != nil {
			return nil, err
		}
		if owner != nil {
			return owner, nil
		}
	}
	return nil, nil
}

// ownsFolders is whether a workspace's recorded folders count as taken.
func ownsFolders(ws *workspace.Workspace) bool {
	return ws.Status != workspace.StatusTrashed && ws.Status != workspace.StatusMissing
}

// claimedFolders lists the folders a workspace claims: its anchor, its typed
// project-entry folder, the folder Import Folder adopted, and (when ownFolder)
// its own workspace folder.
func claimedFolders(store FolderOwnerStore, ws *workspace.Workspace, ownFolder bool) []string {
	var paths []string
	if anchorID := ws.AnchorDirectoryReferenceID(); anchorID != "" {
		if reference, err := ws.GetDirectoryReference(anchorID); err == nil && reference != nil {
			paths = append(paths, reference.Path)
		}
	}
	if locator, err := workspace.GetProjectEntryLocator(ws.SharedData); err == nil &&
		locator != nil && locator.Kind == workspace.ProjectEntryDirectoryReference {
		if reference, referenceErr := ws.GetDirectoryReference(locator.DirectoryReferenceID); referenceErr == nil && reference != nil {
			paths = append(paths, reference.Path)
		}
	}
	if imported, ok := ws.SharedData[folderImportKey].(map[string]any); ok {
		if path, _ := imported["path"].(string); path != "" {
			paths = append(paths, path)
		}
	}
	if ownFolder {
		if folder, err := store.GetFolderPath(ws.ID); err == nil {
			paths = append(paths, folder)
		}
	}
	return paths
}

func sameFolder(selected os.FileInfo, path string) bool {
	if strings.TrimSpace(path) == "" {
		return false
	}
	info, err := os.Stat(path) // #nosec G304 -- a path Ori itself recorded for a workspace; only compared, never read
	return err == nil && os.SameFile(selected, info)
}

// LockAttachCommit serializes every attach that records a folder, from its
// final ownership check to its durable write, across the guided journey and
// the create modal. Without it two requests could both find a folder free and
// both attach it.
func LockAttachCommit() (unlock func()) {
	connectionCommitMu.Lock()
	return connectionCommitMu.Unlock
}

// RecordAttachment binds the chosen entry to the scan whose digest the caller
// verified. Never enroll a file first seen *after* that check. The directory
// stays where it is and receives no writes. ws.ID must already be final.
func (scan ExistingProjectScan) RecordAttachment(ws *workspace.Workspace, name, entry, referenceID string) error {
	if ws == nil || strings.TrimSpace(ws.ID) == "" {
		return ErrInvalid
	}
	fileIdentity, selected := scan.fileIdentities[entry]
	if !selected {
		return ErrEntryNotFound
	}
	ref := workspace.DirectoryReference{ID: referenceID, Name: name, Path: scan.Root, WorkspaceID: ws.ID}
	if scan.projectFolder {
		// The reference is the project itself: its entry names that folder.
		if entry != filepath.Base(scan.Root) {
			return ErrEntryNotFound
		}
		if ws.SharedData == nil {
			ws.SharedData = map[string]any{}
		}
		if err := ws.AddDirectoryReference(ref); err != nil {
			return ErrUnavailable
		}
		if err := workspace.SetProjectEntryLocator(ws.SharedData, workspace.ProjectEntryLocator{
			SchemaVersion: workspace.ProjectEntryLocatorSchemaVersion,
			Kind:          workspace.ProjectEntryDirectoryReference, DirectoryReferenceID: referenceID,
			RelativePath: workspace.ProjectEntryIsReference,
		}); err != nil {
			return ErrInvalid
		}
		return nil
	}
	if folderdigest.IsTargetedProjectFile(entry) {
		// Filesystems without a witness can still attach, but cannot later
		// launch a file solely because its name matches.
		ref.AttachedFileStamp = AttachedFileStamp(ref, entry, scan.rootIdentity, fileIdentity)
		if ref.AttachedFileStamp != "" && CurrentAttachedFileStamp(ref, entry) != ref.AttachedFileStamp {
			return ErrChanged
		}
	}
	if ws.SharedData == nil {
		ws.SharedData = map[string]any{}
	}
	if err := ws.AddDirectoryReference(ref); err != nil {
		return ErrUnavailable
	}
	if err := workspace.SetProjectEntryLocator(ws.SharedData, workspace.ProjectEntryLocator{
		SchemaVersion: workspace.ProjectEntryLocatorSchemaVersion,
		Kind:          workspace.ProjectEntryDirectoryReference, DirectoryReferenceID: referenceID,
		RelativePath: entry,
	}); err != nil {
		return ErrInvalid
	}
	return nil
}
