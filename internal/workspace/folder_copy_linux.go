package workspace

import (
	"golang.org/x/sys/unix"
	"os"
)

func publishFolderCopy(dir *os.File, stage, name string) error {
	return unix.Renameat2(int(dir.Fd()), stage, int(dir.Fd()), name, unix.RENAME_NOREPLACE)
}
