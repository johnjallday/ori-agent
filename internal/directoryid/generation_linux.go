package directoryid

import (
	"fmt"
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

// Generation distinguishes recycled inodes. Use change time conservatively
// when the volume or kernel does not supply a creation timestamp.
func Generation(path string) string {
	var stat unix.Statx_t
	const mask = unix.STATX_BASIC_STATS | unix.STATX_BTIME
	if unix.Statx(unix.AT_FDCWD, path, unix.AT_SYMLINK_NOFOLLOW, mask, &stat) == nil &&
		stat.Mask&unix.STATX_BTIME != 0 && stat.Btime.Sec != 0 {
		if stat.Mode&unix.S_IFMT != unix.S_IFDIR || stat.Ino == 0 {
			return ""
		}
		return fmt.Sprintf("%d:%d:b%d:%d", unix.Mkdev(stat.Dev_major, stat.Dev_minor), stat.Ino, stat.Btime.Sec, stat.Btime.Nsec)
	}
	info, err := os.Lstat(path) // #nosec G304 G703 -- resolved survey path, metadata only
	if err != nil || !info.IsDir() {
		return ""
	}
	id := Witness(info)
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || id == "" {
		return ""
	}
	return fmt.Sprintf("%s:c%d", id, st.Ctim.Nano())
}
