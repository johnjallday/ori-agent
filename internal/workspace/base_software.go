package workspace

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

// A discovered project is metadata, never a workspace or an access grant.
// The caller keeps the physical identities on the server.
type BaseSoftwareFolder struct {
	Name, Marker, Identity string
}

const BaseProjectLimit = 64

func baseProjectName(name string) bool {
	return utf8.ValidString(name) && !strings.HasPrefix(name, ".") && !folderdigest.IsSkippedFolder(name) && !folderdigest.IsProjectBundle(name)
}

// Check only direct marker entries. Never open a manifest, enter .git or
// follow a symlink. Prefer a language marker over repository metadata.
func baseMarker(ctx context.Context, root *os.Root) (string, bool, error) {
	entries, partial, err := readDirectoryPage(root)
	if err != nil {
		return "", false, err
	}
	repo := ""
	for _, entry := range entries {
		if ctx.Err() != nil {
			return "", true, ctx.Err()
		}
		name := entry.Name()
		marker, ok := folderdigest.MatchMarker(name, entry.IsDir())
		if !ok || marker.Shape != folderdigest.ShapeCode {
			continue
		}
		if _, ok = folderdigest.BuiltinCapabilityFor(marker.Shape, marker.Name); !ok {
			continue
		}
		info, err := root.Lstat(name)
		if err != nil {
			partial = true
			continue
		}
		if (!info.IsDir() && !info.Mode().IsRegular()) || info.IsDir() != entry.IsDir() {
			continue
		}
		if marker.Repository {
			repo = marker.Label
			continue
		}
		return marker.Label, partial, nil
	}
	return repo, partial, nil
}

// Verify the path still denotes the handle that was enumerated. In
// particular, a child cannot be replaced by a different folder of that name.
func baseFolderIdentity(dir *os.Root, path string) string {
	opened, err := dir.Stat(".")
	if err != nil || folderdigest.IsDataless(opened) {
		return ""
	}
	id := directoryid.At(path)
	info, err := os.Lstat(path) // #nosec G304 G703 -- server-selected directory, stat only
	if err != nil || !info.IsDir() || !os.SameFile(opened, info) {
		return ""
	}
	return id
}

// DiscoverBaseProjects checks one bounded page of names and at most 64
// immediate children. An explicit individual choice can also be a new project
// with no marker. An unrecognized child of a parent is never offered.
func DiscoverBaseProjects(ctx context.Context, path string, individual bool) ([]BaseSoftwareFolder, string, bool, error) {
	ctx, cancel := context.WithTimeout(ctx, folderdigest.DefaultBudget)
	defer cancel()
	root, _, err := openLinkedRoot(path)
	if err != nil {
		return nil, "", false, err
	}
	defer func() { _ = root.Close() }()
	id := baseFolderIdentity(root, path)
	if id == "" || isWorkspaceFolder(root) || !baseProjectName(filepath.Base(path)) {
		return nil, "", false, ErrSourceExcluded
	}
	if individual {
		marker, partial, err := baseMarker(ctx, root)
		if err != nil {
			return nil, "", false, err
		}
		if marker == "" {
			marker = "Selected project"
		}
		return []BaseSoftwareFolder{{filepath.Base(path), marker, id}}, id, partial, nil
	}
	entries, partial, err := readDirectoryPage(root)
	if err != nil {
		return nil, "", false, err
	}
	var found []BaseSoftwareFolder
	checked := 0
	for _, entry := range entries {
		if !entry.IsDir() || !baseProjectName(entry.Name()) {
			continue
		}
		if checked == BaseProjectLimit || ctx.Err() != nil {
			partial = true
			break
		}
		checked++
		info, err := root.Lstat(entry.Name())
		if err != nil || !info.IsDir() || folderdigest.IsDataless(info) {
			partial = true
			continue
		}
		child, err := openContainedDir(root, entry.Name())
		if err != nil {
			partial = true
			continue
		}
		identity := baseFolderIdentity(child, filepath.Join(path, entry.Name()))
		if identity == "" {
			_ = child.Close()
			partial = true
			continue
		}
		marker, truncated, err := baseMarker(ctx, child)
		_ = child.Close()
		partial = partial || truncated || err != nil
		if err == nil && marker != "" {
			found = append(found, BaseSoftwareFolder{entry.Name(), marker, identity})
		}
	}
	if id != baseFolderIdentity(root, path) {
		return nil, "", false, ErrSourceChanged
	}
	return found, id, partial, nil
}

// ExistingBaseLink uses the same physical duplicate check as Files.
func (w *Workspace) ExistingBaseLink(path string) (*DirectoryReference, error) {
	ref, refusal := existingFolderLink(w.DirectoryReferences, path, filepath.Base(path))
	if refusal != "" {
		return nil, ErrSourceMissing
	}
	return ref, nil
}
