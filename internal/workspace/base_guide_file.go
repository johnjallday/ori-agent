package workspace

import (
	"context"
	"errors"
	"os"
	"path/filepath"

	"github.com/johnjallday/ori-agent/internal/workspacecontinuity"
)

const BaseGuideFilename = "BASE.md"
const baseGuideLimit = 32 << 10

// BaseGuideFile identifies a managed destination, never a linked project.
// An existing file without a digest has not been opened for review.
type BaseGuideFile struct {
	Path, FolderID, Digest string
	Exists                 bool
}

// Anchored workspaces have their own Ori folder. Match its anchor and
// manager on disk, but never resolve a guide relative to that anchor.
func sameGuideWorkspace(ws, disk *Workspace) bool {
	if ws.Shape() == ShapeManaged {
		return ws.Kind == "group" && disk.Shape() == ShapeManaged
	}
	if ws.Kind != "workspace" || ws.Shape() != ShapeAnchored || disk.AnchorDirectoryReferenceID() != ws.AnchorDirectoryReferenceID() {
		return false
	}
	identity, _ := ws.SharedData[EverydayRootKey].(string)
	manager, ok := ws.FindUniqueAgentInstance(ws.EntryAgentName(), "")
	current, present := disk.FindUniqueAgentInstance(ws.EntryAgentName(), "")
	return identity != "" && disk.SharedData[EverydayRootKey] == identity && ok && present && manager.ID != "" && current.ID == manager.ID && current.EntryPoint
}

func (s *FileStore) openGuideFolder(ctx context.Context, ws *Workspace) (*os.Root, BaseGuideFile, error) {
	var target BaseGuideFile
	rel, folder, ok := s.folderFor(ws.ID)
	base := s.BasePath()
	managed := ws.Kind == "group" && ws.Shape() == ShapeManaged
	anchored := ws.Kind == "workspace" && ws.Shape() == ShapeAnchored && ws.SharedData[EverydayRootKey] != nil
	if !ok || (!managed && !anchored) || !filepath.IsLocal(rel) ||
		filepath.Join(base, rel) != folder {
		return nil, target, ErrSourceOutside
	}
	parent, err := os.OpenRoot(base)
	if err != nil {
		return nil, target, ErrSourceUnreadable
	}
	defer func() { _ = parent.Close() }()
	root, err := workspacecontinuity.OpenCanonicalDirectory(parent, filepath.ToSlash(rel))
	if err != nil {
		return nil, target, ErrSourceOutside
	}
	// Check the canonical workspace on the same handle as BASE.md. A
	// replacement directory or a copied project must not receive the guide.
	raw, err := workspacecontinuity.ReadCanonicalFileInRoot(ctx, root, WorkspaceConfigFile, maxNativeWorkspaceBytes)
	if err == nil {
		disk, readErr := FromJSON(raw)
		if readErr == nil && disk.ID == ws.ID && disk.Kind == ws.Kind && disk.OwnerUserID == ws.OwnerUserID &&
			disk.Status == StatusActive && disk.EntryAgentName() == ws.EntryAgentName() && sameGuideWorkspace(ws, disk) {
			target.FolderID = baseFolderIdentity(root, folder)
		}
	}
	if target.FolderID == "" || (anchored && target.FolderID == ws.SharedData[EverydayRootKey]) {
		_ = root.Close()
		return nil, target, ErrSourceChanged
	}
	target.Path = filepath.Join(folder, BaseGuideFilename)
	return root, target, nil
}

func (target *BaseGuideFile) inspect(ctx context.Context, root *os.Root, read bool) ([]byte, error) {
	info, err := root.Lstat(BaseGuideFilename)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > baseGuideLimit {
		return nil, ErrSourceUnreadable
	}
	version := sourceVersion(info)
	if version.Placeholder || version.Links != 1 {
		return nil, ErrSourceUnreadable
	}
	target.Exists = true
	if !read {
		return nil, nil
	}
	data, err := workspacecontinuity.ReadCanonicalFileInRoot(ctx, root, BaseGuideFilename, baseGuideLimit)
	after, statErr := root.Lstat(BaseGuideFilename)
	if err != nil || statErr != nil || sourceVersion(after) != version {
		return nil, ErrSourceChanged
	}
	target.Digest = workspacecontinuity.Digest(data)
	return data, nil
}

// ReadBaseGuideFile allows an unapproved file to be detected without reading it.
func (s *FileStore) ReadBaseGuideFile(ctx context.Context, ws *Workspace, read bool) (BaseGuideFile, []byte, error) {
	root, target, err := s.openGuideFolder(ctx, ws)
	if err != nil {
		return target, nil, err
	}
	defer func() { _ = root.Close() }()
	data, err := target.inspect(ctx, root, read)
	return target, data, err
}

// CommitBaseGuideFile runs the approval transaction with publication as its
// last step. A nil replacement approves reviewed bytes without rewriting them.
// If SQL commit fails after publication the file is unapproved and recoverable
// through review. Never compensate by deleting a file the owner may be editing.
func (s *FileStore) CommitBaseGuideFile(ctx context.Context, ws *Workspace, expected BaseGuideFile, replacement []byte, commit func(publish func() error) error) error {
	if expected.Exists != (expected.Digest != "") || (replacement == nil && !expected.Exists) || len(replacement) > baseGuideLimit {
		return ErrSourceChanged
	}
	release, err := s.enterContinuityWork()
	if err != nil {
		return err
	}
	defer release()
	unlock := s.Lock(ws.ID)
	defer unlock()
	root, target, err := s.openGuideFolder(ctx, ws)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	check := func() error {
		current := target
		if _, err := current.inspect(ctx, root, expected.Exists); err != nil || current != expected ||
			baseFolderIdentity(root, filepath.Dir(target.Path)) != expected.FolderID {
			return ErrSourceChanged
		}
		return nil
	}
	if err := check(); err != nil {
		return err
	}
	if replacement == nil {
		return commit(check)
	}
	// Begin/finish use their own SQL transactions, outside the approval
	// transaction. A refused approval does not leave a pending file change.
	var mutation *workspacecontinuity.FileMutation
	if s.hasLocalConfig() {
		mutation, err = workspacecontinuity.NewLocalStore(s.localConfig.db).BeginFileMutation(ctx, ws.ID, BaseGuideFilename)
		if err != nil {
			return err
		}
	}
	var writeErr error
	err = commit(func() error {
		if err := check(); err != nil {
			return err
		}
		writeErr = workspacecontinuity.ReplaceCanonicalFileInRoot(ctx, root, BaseGuideFilename, expected.Digest, replacement)
		if errors.Is(writeErr, workspacecontinuity.ErrChanged) {
			writeErr = nil
			return ErrSourceChanged
		}
		return writeErr
	})
	if mutation != nil {
		err = errors.Join(err, s.localConfig.finishFileMutation(ctx, mutation, writeErr))
	}
	return err
}
