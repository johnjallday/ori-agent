//go:build !darwin

package workspace

import (
	"os"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

func downloadIdentity(os.FileInfo) string   { return "" }
func entryBirthIdentity(os.FileInfo) string { return "" }

// agentFolderIdentity has no birth time to go by here, only the folder's
// device and inode.
func agentFolderIdentity(info os.FileInfo) string {
	if !info.IsDir() {
		return ""
	}
	return directoryid.Witness(info)
}
