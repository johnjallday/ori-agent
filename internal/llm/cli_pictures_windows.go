//go:build windows

package llm

import (
	"errors"
	"io/fs"
	"os"
)

func holdPictureFolder(*os.File) error { return nil }

func openAbandonedLock(string) (*os.File, error) { return nil, errors.ErrUnsupported }

// ownPictureFolder is false: without the lock an abandoned folder cannot be
// told from one another Ori is using, so none is removed at start.
func ownPictureFolder(fs.FileInfo) bool { return false }
