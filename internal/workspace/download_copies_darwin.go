package workspace

import (
	"errors"
	"os"

	"golang.org/x/sys/unix"
)

// Reading the data fork does not compare a Mac resource fork. Exclude
// files with a resource fork, and fail closed if we cannot check.
func plainDownload(root *os.Root, name string, version SourceVersion) bool {
	file, err := root.OpenFile(name, unix.O_EVTONLY|unix.O_NONBLOCK|unix.O_NOFOLLOW, 0)
	if err != nil {
		return false
	}
	defer func() { _ = file.Close() }()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || sourceVersion(info) != version {
		return false
	}
	n, err := unix.Fgetxattr(int(file.Fd()), "com.apple.ResourceFork", nil) // #nosec G115 -- descriptor returned by macOS open
	return errors.Is(err, unix.ENOATTR) || (err == nil && n == 0)
}
