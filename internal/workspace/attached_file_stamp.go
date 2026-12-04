package workspace

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

// AttachedFileStamp binds a setup-time filesystem witness to one child,
// reference and filename. It is only a comparison; the caller still needs
// the current, owner-authorized reciprocal link and typed locator.
//
// It lives here, beside DirectoryReference, so a move Files makes can carry a
// set-up song's stamp to the folder's new path in the step that moved it
// (home-songs-move C15). projectconnection's functions of the same name call
// these.
func AttachedFileStamp(ref DirectoryReference, entry, directoryID, fileID string) string {
	if ref.WorkspaceID == "" || ref.ID == "" || directoryID == "" || fileID == "" {
		return ""
	}
	digest := sha256.New()
	for _, value := range []string{"attached-file-v1", ref.WorkspaceID, ref.ID, ref.Path, entry, directoryID, fileID} {
		_, _ = digest.Write([]byte(value))
		_, _ = digest.Write([]byte{0})
	}
	return hex.EncodeToString(digest.Sum(nil))
}

// AttachedFileWitnesses are the folder's and the file's identities as they are
// now, read from metadata relative to the pinned folder and never from inside
// the file. ok is false when either is missing, replaced by a link, or not the
// kind it should be.
func AttachedFileWitnesses(folder, entry string) (directoryID, fileID string, ok bool) {
	if !filepath.IsAbs(folder) || filepath.Clean(folder) != folder ||
		!filepath.IsLocal(entry) || entry == "." || filepath.Base(entry) != entry || strings.ContainsAny(entry, `/\`) {
		return "", "", false
	}
	info, err := os.Lstat(folder) // #nosec G304 G703 -- exact persisted/picked project folder; reject symlinks before comparing identities.
	if err != nil || !info.IsDir() {
		return "", "", false
	}
	dir, err := os.OpenRoot(folder) // #nosec G304 G703 -- same checked reference; stat the pinned root again below.
	if err != nil {
		return "", "", false
	}
	defer func() { _ = dir.Close() }()
	rootInfo, err := dir.Stat(".")
	if err != nil || !os.SameFile(rootInfo, info) {
		return "", "", false
	}
	fileInfo, err := dir.Lstat(entry)
	if err != nil || !fileInfo.Mode().IsRegular() {
		return "", "", false
	}
	directoryID, fileID = directoryid.Witness(rootInfo), directoryid.Witness(fileInfo)
	return directoryID, fileID, directoryID != "" && fileID != ""
}

// CurrentAttachedFileStamp inspects only metadata, relative to the pinned
// directory, never reading project bytes. Do not silently enroll an old
// attachment by saving this return value while rendering or opening it.
func CurrentAttachedFileStamp(ref DirectoryReference, entry string) string {
	directoryID, fileID, ok := AttachedFileWitnesses(ref.Path, entry)
	if !ok {
		return ""
	}
	return AttachedFileStamp(ref, entry, directoryID, fileID)
}
