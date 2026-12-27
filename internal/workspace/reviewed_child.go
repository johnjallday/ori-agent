package workspace

import (
	"errors"
	"os"
)

var ErrReviewedParentChanged = errors.New("reviewed workspace destination changed")

// ReviewedChildStore must preserve the directory check through every
// decorator. These projects start without agents or profile snapshots.
type ReviewedChildStore interface {
	SaveReviewedChild(*Workspace, os.FileInfo) error
}

func (s *AgentSnapshotStore) SaveReviewedChild(ws *Workspace, parent os.FileInfo) error {
	store, ok := s.Store.(ReviewedChildStore)
	if !ok || ws == nil || len(ws.GetAgentInstances()) != 0 {
		return ErrReviewedParentChanged
	}
	return store.SaveReviewedChild(ws, parent)
}

// Check the handle itself, then use only handle-relative writes. A rename
// or substitution of sub-workspaces cannot redirect the child or its files.
func createReviewedChild(parentDir, slug string, reviewed os.FileInfo) (*os.Root, error) {
	parent, err := os.OpenRoot(parentDir)
	if err != nil {
		return nil, ErrReviewedParentChanged
	}
	defer func() { _ = parent.Close() }()
	current, err := parent.Stat(".")
	if err != nil || !os.SameFile(current, reviewed) || !sameReviewedFolder(parentDir, parent) {
		return nil, ErrReviewedParentChanged
	}
	if err := parent.Mkdir(slug, 0750); err != nil {
		if errors.Is(err, os.ErrExist) {
			return nil, &FolderSlugConflictError{Slug: slug, ParentDir: parentDir}
		}
		return nil, err
	}
	child, err := parent.OpenRoot(slug)
	if err != nil {
		return nil, err
	}
	entry, err := parent.Lstat(slug)
	info, statErr := child.Stat(".")
	if err != nil || statErr != nil || !entry.IsDir() || !os.SameFile(info, entry) {
		_ = child.Close()
		return nil, ErrReviewedParentChanged
	}
	for _, dir := range []string{FilesDir, NotesDir} {
		if err := child.Mkdir(dir, 0750); err != nil {
			_ = child.Close()
			return nil, err
		}
	}
	return child, nil
}

func sameReviewedFolder(path string, root *os.Root) bool {
	entry, err := os.Lstat(path)
	info, statErr := root.Stat(".")
	return err == nil && statErr == nil && entry.IsDir() && os.SameFile(entry, info)
}

// CanNestChild checks the same physical hierarchy as saveFenced.
func (s *FileStore) CanNestChild(parentID string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.cache[parentID] != nil && s.getNestingDepth(parentID) < MaxNestingDepth
}
