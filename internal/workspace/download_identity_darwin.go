//go:build darwin

package workspace

import (
	"os"
	"strconv"
	"syscall"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

// Birth time distinguishes a reused inode without mistaking a rename (which
// changes ctime) for a new download. Never sent to the browser or the lead.
func downloadIdentity(info os.FileInfo) string {
	s, ok := info.Sys().(*syscall.Stat_t)
	id := directoryid.Witness(info)
	if !ok || id == "" || !info.Mode().IsRegular() {
		return ""
	}
	return id + ":" + strconv.FormatInt(s.Birthtimespec.Nano(), 10)
}
