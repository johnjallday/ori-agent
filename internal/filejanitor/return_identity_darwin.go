package filejanitor

import (
	"fmt"
	"os"
	"syscall"
)

// Unlike a short-lived move check, a note can outlive reuse of an inode.
func returnIdentity(_ string, info os.FileInfo) string {
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || st.Ino == 0 || st.Birthtimespec.Sec == 0 {
		return ""
	}
	return fmt.Sprintf("%s:%d:%d", platformFileID(info), st.Birthtimespec.Sec, st.Birthtimespec.Nsec)
}
