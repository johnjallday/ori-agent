package chromefolder

import "golang.org/x/sys/unix"

// exchange swaps two folders in one step, so the path is never empty.
func exchange(a, b string) error {
	return unix.RenamexNp(a, b, unix.RENAME_SWAP)
}
