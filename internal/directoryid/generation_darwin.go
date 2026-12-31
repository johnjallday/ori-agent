package directoryid

import (
	"fmt"
	"os"
	"syscall"
)

// Generation includes the creation time so a recycled inode does not
// inherit another directory's corrections or sharing. On filesystems
// without it, prefer losing a match on change to reusing a bare inode.
func Generation(path string) string {
	info, err := os.Lstat(path) // #nosec G304 G703 -- resolved survey path, metadata only
	if err != nil || !info.IsDir() {
		return ""
	}
	id := Witness(info)
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || id == "" {
		return ""
	}
	if stat.Birthtimespec.Sec != 0 {
		return fmt.Sprintf("%s:b%d", id, stat.Birthtimespec.Nano())
	}
	return fmt.Sprintf("%s:c%d", id, stat.Ctimespec.Nano())
}
