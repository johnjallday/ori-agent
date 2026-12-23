//go:build !windows

package llm

import (
	"io/fs"
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

// holdPictureFolder takes the folder's lock without waiting. The system
// releases it when the file is closed or the process ends, however it ends.
func holdPictureFolder(lock *os.File) error {
	return unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB)
}

// openAbandonedLock opens an existing lock file, never through a link.
func openAbandonedLock(path string) (*os.File, error) {
	// #nosec G304 -- a fixed name in a folder checked to be Ori's own.
	return os.OpenFile(path, os.O_RDWR|syscall.O_NOFOLLOW, 0)
}

func ownPictureFolder(info fs.FileInfo) bool {
	owner, ok := info.Sys().(*syscall.Stat_t)
	return ok && int(owner.Uid) == os.Getuid()
}
