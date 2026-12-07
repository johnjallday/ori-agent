package workspace

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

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

// AttachedFolderFile is one regular file directly inside an attached folder:
// its name, its size and when it was last saved, never anything read from
// inside it.
type AttachedFolderFile struct {
	Name       string
	Size       int64
	ModifiedAt time.Time
}

// maxAttachedFolderEntries bounds one listing of an attached folder.
const maxAttachedFolderEntries = 5000

// AttachedFolderFiles lists the regular files directly inside the pinned
// folder whose names accept takes, with the folder's identity as read through
// the handle the names came from, so a caller can hold the list to the folder
// a stamp witnessed. Folders, links, names that start with a dot and anything
// else that is not a regular file are left out; nothing below the folder is
// read. ok is false when the folder is missing or replaced by a link, cannot
// be read, or holds more entries than one listing reads.
func AttachedFolderFiles(folder string, accept func(name string) bool) (directoryID string, files []AttachedFolderFile, ok bool) {
	if accept == nil || !filepath.IsAbs(folder) || filepath.Clean(folder) != folder {
		return "", nil, false
	}
	info, err := os.Lstat(folder) // #nosec G304 G703 -- exact persisted project folder; reject symlinks before comparing identities.
	if err != nil || !info.IsDir() {
		return "", nil, false
	}
	dir, err := os.OpenRoot(folder) // #nosec G304 G703 -- same checked reference; stat the pinned root again below.
	if err != nil {
		return "", nil, false
	}
	defer func() { _ = dir.Close() }()
	rootInfo, err := dir.Stat(".")
	if err != nil || !os.SameFile(rootInfo, info) {
		return "", nil, false
	}
	handle, err := dir.Open(".")
	if err != nil {
		return "", nil, false
	}
	defer func() { _ = handle.Close() }()
	entries, err := handle.ReadDir(maxAttachedFolderEntries + 1)
	if (err != nil && !errors.Is(err, io.EOF)) || len(entries) > maxAttachedFolderEntries {
		return "", nil, false
	}
	for _, entry := range entries {
		name := entry.Name()
		if name == "" || strings.HasPrefix(name, ".") || strings.ContainsAny(name, "/\\\x00") || !accept(name) {
			continue
		}
		// The no-follow stat is the answer, not the listing's type: a link put
		// in a file's place since the listing is left out.
		fileInfo, err := dir.Lstat(name)
		if err != nil || !fileInfo.Mode().IsRegular() {
			continue
		}
		files = append(files, AttachedFolderFile{Name: name, Size: fileInfo.Size(), ModifiedAt: fileInfo.ModTime().UTC()})
	}
	directoryID = directoryid.Witness(rootInfo)
	return directoryID, files, directoryID != ""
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
