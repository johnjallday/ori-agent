package filejanitor

import (
	"fmt"
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

func returnIdentity(path string, info os.FileInfo) string {
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return ""
	}
	var x unix.Statx_t
	if unix.Statx(unix.AT_FDCWD, path, unix.AT_SYMLINK_NOFOLLOW, unix.STATX_BASIC_STATS|unix.STATX_BTIME, &x) != nil || x.Mask&unix.STATX_BTIME == 0 || x.Btime.Sec == 0 || x.Ino == 0 || x.Ino != st.Ino || unix.Mkdev(x.Dev_major, x.Dev_minor) != st.Dev || x.Mode&unix.S_IFMT != unix.S_IFREG {
		return ""
	}
	return fmt.Sprintf("%s:%d:%d", platformFileID(info), x.Btime.Sec, x.Btime.Nsec)
}
