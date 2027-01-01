package homecategories

import (
	"os"
	"syscall"
)

// Called only for a single-link regular file accepted by pointerFile.
func pointerChange(info os.FileInfo) int64 {
	return info.Sys().(*syscall.Stat_t).Ctimespec.Nano()
}
