package projectconnection

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// AttachedFileStamp binds a setup-time filesystem witness to one child,
// reference and filename. It is only a comparison; the caller still needs
// the current, owner-authorized reciprocal link and typed locator.
func AttachedFileStamp(ref workspace.DirectoryReference, entry, directoryID, fileID string) string {
	if ref.WorkspaceID == "" || ref.ID == "" || directoryID == "" || fileID == "" {
		return ""
	}
	return digestStrings("attached-file-v1", ref.WorkspaceID, ref.ID, ref.Path, entry, directoryID, fileID)
}

// CurrentAttachedFileStamp inspects only metadata, relative to the pinned
// directory, never reading project bytes. Do not silently enroll an old
// attachment by saving this return value while rendering or opening it.
func CurrentAttachedFileStamp(ref workspace.DirectoryReference, entry string) string {
	if !filepath.IsAbs(ref.Path) || filepath.Clean(ref.Path) != ref.Path ||
		!filepath.IsLocal(entry) || entry == "." || filepath.Base(entry) != entry || strings.ContainsAny(entry, `/\`) {
		return ""
	}
	info, err := os.Lstat(ref.Path) // #nosec G304 G703 -- exact persisted/picked project folder; reject symlinks before comparing identities.
	if err != nil || !info.IsDir() {
		return ""
	}
	dir, err := os.OpenRoot(ref.Path) // #nosec G304 G703 -- same checked reference; stat the pinned root again below.
	if err != nil {
		return ""
	}
	defer func() { _ = dir.Close() }()
	rootInfo, err := dir.Stat(".")
	if err != nil || !os.SameFile(rootInfo, info) {
		return ""
	}
	fileInfo, err := dir.Lstat(entry)
	if err != nil || !fileInfo.Mode().IsRegular() {
		return ""
	}
	return AttachedFileStamp(ref, entry, directoryid.Witness(rootInfo), directoryid.Witness(fileInfo))
}
