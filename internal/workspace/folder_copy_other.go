//go:build !darwin && !linux

package workspace

import (
	"errors"
	"os"
)

func publishFolderCopy(*os.File, string, string) error {
	return errors.New("This platform cannot safely publish a folder copy without replacing existing files")
}
