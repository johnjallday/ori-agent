package workspace

import (
	"errors"
	"os"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

// makeMoveFolder makes the folder a confirmed move goes into (C4), directly
// inside dir, and returns it held open with its witness. It never replaces an
// entry: a name taken since it was checked is os.ErrExist.
func makeMoveFolder(dir *os.Root, name string) (*os.Root, string, error) {
	if err := dir.Mkdir(name, 0o750); err != nil {
		return nil, "", err
	}
	made, err := openContainedDir(dir, name)
	if err != nil {
		return nil, "", err
	}
	info, err := made.Stat(".")
	if err != nil {
		_ = made.Close()
		return nil, "", err
	}
	witness := directoryid.Witness(info)
	if witness == "" {
		_ = made.Close()
		return nil, "", errors.New("the new folder has no identity")
	}
	return made, witness, nil
}
