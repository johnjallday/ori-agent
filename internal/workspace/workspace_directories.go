package workspace

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

// BaseItemID keeps existing links compatible until their first relink.
func (d DirectoryReference) BaseItemID() string {
	if d.BaseCollectionID != "" {
		return d.BaseCollectionID
	}
	return d.ID
}

// AddDirectoryReference adds a directory reference to the workspace
func (w *Workspace) AddDirectoryReference(dir DirectoryReference) error {
	w.mu.Lock()
	defer w.mu.Unlock()

	if dir.Name == "" {
		return fmt.Errorf("directory reference name is required")
	}
	if dir.Path == "" {
		return fmt.Errorf("directory reference path is required")
	}

	// Validate path exists and is a directory
	info, err := os.Stat(dir.Path)
	if err != nil {
		if os.IsNotExist(err) {
			return fmt.Errorf("directory does not exist: %s", dir.Path)
		}
		return fmt.Errorf("failed to access directory: %w", err)
	}
	if !info.IsDir() {
		return fmt.Errorf("path is not a directory: %s", dir.Path)
	}

	if dir.ID == "" {
		dir.ID = uuid.New().String()
	}
	now := time.Now()
	if dir.CreatedAt.IsZero() {
		dir.CreatedAt = now
	}
	dir.UpdatedAt = now
	dir.WorkspaceID = w.ID

	w.DirectoryReferences = append(w.DirectoryReferences, dir)
	w.UpdatedAt = now
	return nil
}

// UpdateDirectoryReference updates an existing directory reference in the workspace
func (w *Workspace) UpdateDirectoryReference(dir DirectoryReference) error {
	w.mu.Lock()
	defer w.mu.Unlock()

	// Validate path if it changed
	if dir.Path != "" {
		info, err := os.Stat(dir.Path)
		if err != nil {
			if os.IsNotExist(err) {
				return fmt.Errorf("directory does not exist: %s", dir.Path)
			}
			return fmt.Errorf("failed to access directory: %w", err)
		}
		if !info.IsDir() {
			return fmt.Errorf("path is not a directory: %s", dir.Path)
		}
	}

	for i := range w.DirectoryReferences {
		if w.DirectoryReferences[i].ID == dir.ID {
			if w.DirectoryReferences[i].Purpose == "sample_library" {
				return fmt.Errorf("sample library directory reference requires an explicit revocation review")
			}
			dir.UpdatedAt = time.Now()
			dir.WorkspaceID = w.ID
			dir.BaseCollectionID = w.DirectoryReferences[i].BaseCollectionID
			if dir.Path != w.DirectoryReferences[i].Path {
				if w.Kind == "group" {
					dir.BaseCollectionID = uuid.NewString()
				}
				dir.BaseProjectMarker = ""
			}
			// Preserve created timestamp
			dir.CreatedAt = w.DirectoryReferences[i].CreatedAt
			w.DirectoryReferences[i] = dir
			w.UpdatedAt = dir.UpdatedAt
			return nil
		}
	}

	return fmt.Errorf("directory reference %s not found in workspace", dir.ID)
}

// DeleteDirectoryReference removes a directory reference from the workspace
func (w *Workspace) DeleteDirectoryReference(id string) error {
	w.mu.Lock()
	defer w.mu.Unlock()

	if anchorID := AnchorIDFromSharedData(w.SharedData); anchorID != "" && id == anchorID {
		return fmt.Errorf("the anchored folder cannot be removed; relink it instead")
	}

	for i := range w.DirectoryReferences {
		if w.DirectoryReferences[i].ID == id {
			if w.DirectoryReferences[i].Purpose == "sample_library" {
				return fmt.Errorf("sample library directory reference requires an explicit revocation review")
			}
			w.DirectoryReferences = append(w.DirectoryReferences[:i], w.DirectoryReferences[i+1:]...)
			// The link and its access end together, whoever removes the link.
			w.removeLinkedFolderGrantLocked(id)
			w.UpdatedAt = time.Now()
			return nil
		}
	}

	return fmt.Errorf("directory reference %s not found in workspace", id)
}

// GetDirectoryReference retrieves a directory reference by ID
func (w *Workspace) GetDirectoryReference(id string) (*DirectoryReference, error) {
	w.mu.RLock()
	defer w.mu.RUnlock()

	for i := range w.DirectoryReferences {
		if w.DirectoryReferences[i].ID == id {
			dirCopy := w.DirectoryReferences[i]
			return &dirCopy, nil
		}
	}

	return nil, fmt.Errorf("directory reference %s not found in workspace", id)
}

// ListDirectoryFiles lists all files in a directory reference
func (w *Workspace) ListDirectoryFiles(dirID string) ([]FileInfo, error) {
	dir, err := w.GetDirectoryReference(dirID)
	if err != nil {
		return nil, err
	}
	if dir.Purpose == "sample_library" {
		return nil, fmt.Errorf("sample library roots are available only through bounded catalog actions")
	}
	if pathInProjectFolder(dir.Path) {
		return nil, ErrDirectoryProject
	}

	var files []FileInfo
	err = filepath.Walk(dir.Path, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}

		// Get relative path from directory root
		relPath, err := filepath.Rel(dir.Path, path)
		if err != nil {
			return err
		}

		// Skip the root directory itself
		if relPath == "." {
			return nil
		}

		var stamp string
		if info.Mode().IsRegular() {
			change, _ := sourceChange(info)
			stamp = directoryid.FileListingStamp(w.ID, dirID, relPath, directoryid.Witness(info), info.ModTime().UnixNano(), change)
		}
		files = append(files, FileInfo{
			FileStamp:    stamp,
			Name:         info.Name(),
			RelativePath: relPath,
			Size:         info.Size(),
			IsDir:        info.IsDir(),
			ModTime:      info.ModTime(),
		})
		// A project folder is listed by its name and never walked into.
		if info.IsDir() && folderdigest.IsProjectBundle(info.Name()) {
			return filepath.SkipDir
		}

		return nil
	})

	if err != nil {
		return nil, fmt.Errorf("failed to list directory files: %w", err)
	}

	return files, nil
}

// readWorkspaceFolderMeta reports whether absPath is a workspace folder — i.e.
// it directly contains a workspace.json — and, if so, returns the workspace id
// and name read from it. Filesystem-only; the caller decides whether the id is
// registered. Any read/parse error is treated as "not a workspace folder".
func readWorkspaceFolderMeta(absPath string) (id, name string, ok bool) {
	// absPath is enumerated by walking the linked directory itself (filepath.Walk
	// + filepath.Rel keep every entry inside that directory), and only the fixed
	// workspace.json filename is appended — so this cannot read outside the
	// linked folder the user explicitly attached.
	data, err := os.ReadFile(filepath.Join(absPath, WorkspaceConfigFile)) // #nosec G304 G703
	if err != nil {
		return "", "", false
	}
	ws, err := FromJSON(data)
	if err != nil || ws == nil || ws.ID == "" {
		return "", "", false
	}
	return ws.ID, ws.Name, true
}

// annotateWorkspaceEntries marks directory entries that are themselves
// registered workspace folders so the linked-folder explorer can surface them
// as openable workspace references. basePath is the linked directory root;
// entries' RelativePath values are relative to it. Only directories whose
// workspace.json id is registered in store are annotated; everything else is
// left as an ordinary folder. Detection never fails the listing.
func annotateWorkspaceEntries(store Store, basePath string, files []FileInfo) {
	if store == nil {
		return
	}
	for i := range files {
		if !files[i].IsDir {
			continue
		}
		id, folderName, ok := readWorkspaceFolderMeta(filepath.Join(basePath, files[i].RelativePath))
		if !ok {
			continue
		}
		registered, err := store.Get(id)
		if err != nil || registered == nil {
			// Has a workspace.json but isn't registered in this app — treat it
			// as an ordinary folder (registered-only).
			continue
		}
		files[i].IsWorkspace = true
		files[i].WorkspaceID = id
		files[i].WorkspaceSlug = registered.FolderSlug
		// Prefer the authoritative registered name; fall back to the folder's.
		files[i].WorkspaceName = registered.Name
		if files[i].WorkspaceName == "" {
			files[i].WorkspaceName = folderName
		}
	}
}

// ReadDirectoryFile reads the content of a file in a directory reference.
// The path is resolved by OpenDirectoryFile, so a symbolic link that leaves
// the directory is refused the same way ".." and absolute paths are.
func (w *Workspace) ReadDirectoryFile(dirID string, relativePath string) ([]byte, error) {
	dir, err := w.GetDirectoryReference(dirID)
	if err != nil {
		return nil, err
	}
	if dir.Purpose == "sample_library" {
		return nil, fmt.Errorf("sample library roots are available only through bounded catalog actions")
	}
	if strings.TrimSpace(relativePath) == "" {
		return nil, fmt.Errorf("path is required")
	}
	_, fullPath, _, err := w.OpenDirectoryFile(dirID, relativePath)
	if err != nil {
		if errors.Is(err, ErrDirectoryNotFound) {
			return nil, fmt.Errorf("file not found: %s", relativePath)
		}
		return nil, err
	}
	content, err := os.ReadFile(fullPath) // #nosec G304 G703 -- resolved and contained by OpenDirectoryFile
	if err != nil {
		if os.IsNotExist(err) {
			return nil, fmt.Errorf("file not found: %s", relativePath)
		}
		return nil, fmt.Errorf("failed to read file: %w", err)
	}
	return content, nil
}

// validateRelativePath checks for directory traversal attempts
func validateRelativePath(path string) error {
	if path == "" {
		return fmt.Errorf("path is required")
	}

	// Clean the path to normalize it
	cleanPath := filepath.Clean(path)

	// Check for absolute paths
	if filepath.IsAbs(cleanPath) {
		return fmt.Errorf("absolute paths are not allowed")
	}

	// Check for directory traversal
	if strings.HasPrefix(cleanPath, "..") || strings.Contains(cleanPath, string(filepath.Separator)+"..") {
		return fmt.Errorf("directory traversal is not allowed")
	}

	return nil
}
