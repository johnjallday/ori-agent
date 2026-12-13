//go:build !windows

package directoryid

import "os"

// At identifies a directory, not a symlink or the files inside it.
func At(path string) string {
	info, err := os.Lstat(path) // #nosec G304 G703 -- host-resolved directory; metadata only
	if err != nil || !info.IsDir() {
		return ""
	}
	return Witness(info)
}
