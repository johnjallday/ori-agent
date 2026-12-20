package workspace

import "errors"

// folderEvent is what the kernel said about one watched folder.
type folderEvent int

const (
	// folderChanged: an entry was added, removed or renamed. It names nothing;
	// the reader lists the folder to learn what.
	folderChanged folderEvent = iota
	// folderGone: the folder itself was moved, deleted or revoked. Nothing
	// follows it.
	folderGone
)

// folderEvents watches one folder and none of the files in it.
//
// The shared internal/filewatcher cannot hold a real Downloads: on macOS its
// library opens one descriptor for every file in the folder (6,005 for 6,000
// files), and once the process runs out of them nothing else can be opened
// either. It would also open each new download, which arrivals must never do.
// Content written to a file raises no event here, so a growing file is noticed
// by its metadata instead.
type folderEvents interface {
	Events() <-chan folderEvent
	Close()
}

var errFolderEventsUnsupported = errors.New("folder events are not supported on this platform")
