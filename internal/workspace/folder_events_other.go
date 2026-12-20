//go:build !darwin

package workspace

// The Mailroom is a local Mac feature, so nothing else needs a source.
func watchFolder(string, string) (folderEvents, error) { return nil, errFolderEventsUnsupported }
