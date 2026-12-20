//go:build !darwin

package workspace

import "errors"

// The Mailroom is a local Mac feature, so nothing else needs a source.
func watchFolder(string, string) (folderEvents, error) {
	return nil, errors.New("folder events are not supported on this platform")
}
