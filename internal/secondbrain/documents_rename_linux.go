package secondbrain

import (
	"golang.org/x/sys/unix"
	"os"
)

const canExchangeCapture = true

func exchangeCapture(parent *os.File, a, b string) error {
	return unix.Renameat2(int(parent.Fd()), a, int(parent.Fd()), b, unix.RENAME_EXCHANGE)
}

func publishNewProject(parent *os.File, stage, name string) error {
	return unix.Renameat2(int(parent.Fd()), stage, int(parent.Fd()), name, unix.RENAME_NOREPLACE)
}
