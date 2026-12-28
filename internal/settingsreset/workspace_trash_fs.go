package settingsreset

import (
	"bytes"
	"errors"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"github.com/johnjallday/ori-agent/internal/durable"
)

// Use the same home Trash locations as platform.MoveToTrash. Reset needs a
// deterministic name that survives process loss and an exclusive rename.
// Windows recycling may silently delete instead, so it is never used here.
type trashPaths struct{ files, info string }

func systemTrashPaths() (trashPaths, error) {
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return trashPaths{}, errArchiveVolume
	}
	home, err = resolvePath(home)
	if err != nil {
		return trashPaths{}, err
	}
	switch runtime.GOOS {
	case "darwin":
		return trashPaths{files: filepath.Join(home, ".Trash")}, nil
	case "linux":
		data := os.Getenv("XDG_DATA_HOME")
		if data == "" {
			data = filepath.Join(home, ".local", "share")
		}
		if !filepath.IsAbs(data) || filepath.Clean(data) != data {
			return trashPaths{}, errArchiveVolume
		}
		return trashPaths{files: filepath.Join(data, "Trash", "files"), info: filepath.Join(data, "Trash", "info")}, nil
	default:
		return trashPaths{}, errArchiveVolume
	}
}

func trashName(operationID, slug string) string { return slug + " (Ori " + operationID + ")" }

// A preview only inspects the nearest existing parent. Missing Trash
// directories may be created at pre-start, never during a GET or admission.
func (t trashPaths) available(root string) bool {
	for _, dir := range []string{t.files, t.info} {
		if dir == "" {
			continue
		}
		if resolved, err := resolvePath(dir); err != nil || resolved != dir {
			return false
		}
		for {
			if _, err := os.Lstat(dir); !os.IsNotExist(err) {
				break
			}
			dir = filepath.Dir(dir)
		}
		parents, err := openArchiveParents(root, dir)
		if err != nil {
			return false
		}
		writable := trashParentWritable(parents.source) && trashParentWritable(parents.destination)
		parents.close()
		if !writable {
			return false
		}
	}
	return true
}

func (t trashPaths) unoccupied(name string) bool {
	if _, err := os.Lstat(filepath.Join(t.files, name)); !os.IsNotExist(err) {
		return false
	}
	if t.info == "" {
		return true
	}
	_, err := os.Lstat(filepath.Join(t.info, name+".trashinfo"))
	return os.IsNotExist(err)
}

func (t trashPaths) prepare(root string) error {
	if !t.available(root) {
		return errArchiveVolume
	}
	for _, dir := range []string{t.files, t.info} {
		if dir == "" {
			continue
		}
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
	}
	if !t.available(root) {
		return errArchiveVolume
	}
	return nil
}

// FreeDesktop requires the matching restoration metadata before rename. On
// retry, only the identical regular file is acceptable. Never replace it.
func (t trashPaths) ensureInfo(name, source string, when time.Time, moved bool) error {
	if t.info == "" {
		return nil
	}
	data := []byte("[Trash Info]\nPath=" + (&url.URL{Path: source}).EscapedPath() + "\nDeletionDate=" + when.Local().Format("2006-01-02T15:04:05") + "\n")
	root, err := os.OpenRoot(t.info) // #nosec G703 -- independently resolved and checked local system Trash.
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	path := name + ".trashinfo"
	if !moved {
		file, err := root.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if err == nil {
			_, err = file.Write(data)
			if err = errors.Join(err, durable.Sync(file), file.Close()); err != nil {
				return err
			}
			parent, err := root.Open(".")
			if err != nil {
				return err
			}
			return errors.Join(durable.Sync(parent), parent.Close())
		}
		if !os.IsExist(err) {
			return err
		}
	}
	file, err := archiveFileAt(root, path)
	if err != nil {
		return err
	}
	defer func() { _ = file.Close() }()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return errArchiveDestination
	}
	got, err := io.ReadAll(io.LimitReader(file, int64(len(data)+1)))
	if err != nil || !bytes.Equal(got, data) {
		return errArchiveDestination
	}
	return nil
}
