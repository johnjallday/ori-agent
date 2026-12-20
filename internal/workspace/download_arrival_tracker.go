package workspace

import (
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/filewatcher"
)

const (
	// downloadSettle is how long a file stays unchanged before it is ready.
	downloadSettle = 30 * time.Second
	// downloadBurst lets files that finish together join one notice.
	downloadBurst = 3 * time.Second
)

// downloadsListing is every loose file in Downloads, not the Mailroom's
// first 500 entries: a new file can be anywhere in the folder's order.
type downloadsListing struct {
	rootID string
	files  []DirectoryEntry
	// partials are the names of downloads still being written.
	partials []string
}

// listDownloads reads names and metadata only. It opens no file, and it never
// follows a link or enters a folder.
func listDownloads(path string) (downloadsListing, error) {
	root, id, err := openLinkedRoot(path)
	if err != nil {
		return downloadsListing{}, err
	}
	defer func() { _ = root.Close() }()
	dir, err := root.Open(".")
	if err != nil {
		return downloadsListing{}, containedOpenError(err)
	}
	defer func() { _ = dir.Close() }()
	entries, err := dir.ReadDir(-1)
	if err != nil {
		return downloadsListing{}, containedOpenError(err)
	}
	listing := downloadsListing{rootID: id}
	for _, entry := range entries {
		name := entry.Name()
		if filewatcher.IsPartialDownload(name) {
			// Safari's is a folder, the others are files.
			listing.partials = append(listing.partials, name)
			continue
		}
		if entry.Type()&fs.ModeType != 0 {
			continue
		}
		if file, ok := downloadEntry(root, name); ok {
			listing.files = append(listing.files, file)
		}
	}
	return listing, nil
}

// downloadEntry is one loose file as the Mailroom's listing describes it.
func downloadEntry(root *os.Root, name string) (DirectoryEntry, bool) {
	if filepath.Base(name) != name || ContainedEntryExcluded(name) || filewatcher.ShouldIgnoreFile(name) {
		return DirectoryEntry{}, false
	}
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() {
		return DirectoryEntry{}, false
	}
	id := downloadIdentity(info)
	if id == "" {
		return DirectoryEntry{}, false
	}
	return DirectoryEntry{Name: name, RelativePath: name, Kind: "file", Size: info.Size(), ModTime: info.ModTime(),
		Version: sourceVersion(info), downloadID: id, mode: info.Mode()}, true
}

// holdsPlace says an empty file is only keeping the name of a download still
// being written beside it: Firefox makes "Report.pdf" at 0 bytes next to
// "Report.pdf.part" or "Report.x1Yz.pdf.part" and replaces it at the end.
func (l downloadsListing) holdsPlace(file DirectoryEntry) bool {
	if file.Size != 0 {
		return false
	}
	name := strings.ToLower(file.Name)
	stem := strings.TrimSuffix(name, filepath.Ext(name)) + "."
	return slices.ContainsFunc(l.partials, func(partial string) bool {
		partial = strings.ToLower(partial)
		return strings.HasPrefix(partial, name+".") || strings.HasPrefix(partial, stem)
	})
}

// arrivedFile is one file on its way to a notice, or in one. Its name is for
// showing and for finding it again; only its identity is ever saved.
type arrivedFile struct {
	DirectoryEntry
	since time.Time // unchanged since
	seq   int       // order in the open notice
}

// arrivalTracker decides which files arrived while it was watching. It holds
// no folder, clock or lock of its own.
type arrivalTracker struct {
	// primed is false until the first listing, whose files are the backlog.
	primed bool
	// known files are never announced again here: the backlog, files already
	// announced, files left in Downloads and files Ori put back. A file keeps
	// its identity when it is renamed, or moved away and back.
	known   map[string]bool
	pending map[string]arrivedFile
	open    []arrivedFile
	seq     int
	// names is who last held each name, to tell a document an app saved from
	// another download.
	names map[string]string
}

func newArrivalTracker() *arrivalTracker {
	return &arrivalTracker{known: map[string]bool{}, pending: map[string]arrivedFile{}, names: map[string]string{}}
}

// savedOver says id is the document old was, written again by an app. Apps
// save to a new file and put it under the old name with the old creation date,
// which is the last part of an identity. A download starts a date of its own.
func savedOver(old, id string) bool {
	a, b := strings.LastIndex(old, ":"), strings.LastIndex(id, ":")
	return a > 0 && b > 0 && old != id && old[a:] == id[b:]
}

// list takes one complete listing. asOf is when a file first seen here last
// changed: now while the folder is watched, or what its own times say when it
// was listed only once, on a return.
func (t *arrivalTracker) list(listing downloadsListing, now time.Time, left func(string) bool, asOf func(DirectoryEntry) time.Time) {
	present := make(map[string]DirectoryEntry, len(listing.files))
	for _, file := range listing.files {
		present[file.downloadID] = file
	}
	for _, file := range listing.files {
		id, old := file.downloadID, t.names[file.Name]
		t.names[file.Name] = id
		if _, still := present[old]; still || t.known[id] || !t.known[old] || !savedOver(old, id) {
			continue
		}
		t.known[id] = true
		for i := range t.open {
			if t.open[i].downloadID == old {
				t.open[i].downloadID = id
			}
		}
	}
	for id := range t.pending {
		if _, ok := present[id]; !ok {
			delete(t.pending, id)
		}
	}
	t.open = slices.DeleteFunc(t.open, func(f arrivedFile) bool { _, ok := present[f.downloadID]; return !ok })
	for i := range t.open {
		t.open[i].DirectoryEntry = present[t.open[i].downloadID]
	}
	for _, file := range listing.files {
		id := file.downloadID
		if t.known[id] {
			continue
		}
		if listing.holdsPlace(file) {
			// Not backlog either: the finished file takes its place.
			delete(t.pending, id)
			continue
		}
		if !t.primed || left(id) {
			t.known[id] = true
			delete(t.pending, id)
			continue
		}
		if before, ok := t.pending[id]; ok {
			t.pending[id] = before.seen(file, now)
			continue
		}
		t.pending[id] = arrivedFile{DirectoryEntry: file, since: asOf(file)}
	}
	t.primed = true
}

// seen is the same file looked at again.
func (f arrivedFile) seen(now DirectoryEntry, at time.Time) arrivedFile {
	if now.Version != f.Version {
		f.since = at
		// The file's own times say when the last change was, if they moved.
		if changed := lastChange(now); changed.After(lastChange(f.DirectoryEntry)) && changed.Before(at) {
			f.since = changed
		}
	}
	f.DirectoryEntry = now
	return f
}

// lastChange is the newer of a file's two change times. A rename, or metadata
// a browser adds at the end, moves the second.
func lastChange(e DirectoryEntry) time.Time {
	return time.Unix(0, max(e.Version.Modified, e.Version.Changed))
}

// settledAt is when a file first listed on a return was last changed. A time
// in the future proves nothing, so it counts as just now.
func settledAt(now time.Time) func(DirectoryEntry) time.Time {
	return func(e DirectoryEntry) time.Time {
		if changed := lastChange(e); changed.Before(now) {
			return changed
		}
		return now
	}
}

// due is when the next waiting file is ready, stretched a little when another
// is about to be, so files that finish together are announced together.
func (t *arrivalTracker) due(settle time.Duration) (time.Time, bool) {
	var first time.Time
	for _, f := range t.pending {
		if at := f.since.Add(settle); first.IsZero() || at.Before(first) {
			first = at
		}
	}
	if first.IsZero() {
		return first, false
	}
	last := first
	for _, f := range t.pending {
		if at := f.since.Add(settle); at.After(last) && !at.After(first.Add(downloadBurst)) {
			last = at
		}
	}
	return last, true
}

// settle looks again at every file that has waited long enough. look reads it
// as it is now (false: it left, or it is another file), and announces says the
// Inbox would list it as new. With once, a file that changed is dropped to
// wait for the next listing rather than watched.
func (t *arrivalTracker) settle(now time.Time, wait time.Duration, once bool, look func(arrivedFile) (DirectoryEntry, bool), announces func(DirectoryEntry) bool) {
	var ready []arrivedFile
	for id, file := range t.pending {
		if now.Before(file.since.Add(wait)) {
			continue
		}
		entry, ok := look(file)
		if !ok {
			delete(t.pending, id)
			continue
		}
		if entry.Version != file.Version {
			if once {
				delete(t.pending, id)
				continue
			}
			t.pending[id] = file.seen(entry, now)
			if now.Before(t.pending[id].since.Add(wait)) {
				continue
			}
		}
		delete(t.pending, id)
		if announces(entry) {
			// Not announced is not decided: the next change looks again.
			t.known[id] = true
			ready = append(ready, arrivedFile{DirectoryEntry: entry, since: file.since})
		}
	}
	slices.SortFunc(ready, func(a, b arrivedFile) int {
		if c := a.since.Compare(b.since); c != 0 {
			return c
		}
		return strings.Compare(a.Name, b.Name)
	})
	for _, file := range ready {
		t.seq++
		file.seq = t.seq
		t.open = append(t.open, file)
	}
}

// returned marks a file Ori itself put back. It is not an arrival.
func (t *arrivalTracker) returned(id string) {
	t.known[id] = true
	delete(t.pending, id)
}

// refind follows the files of the open notice to where a listing has them now:
// renamed, or saved again in place by an app. It takes in nothing new.
func (t *arrivalTracker) refind(listing downloadsListing) {
	for i, file := range t.open {
		at := slices.IndexFunc(listing.files, func(now DirectoryEntry) bool { return now.downloadID == file.downloadID })
		if at < 0 {
			at = slices.IndexFunc(listing.files, func(now DirectoryEntry) bool {
				return now.Name == file.Name && !t.known[now.downloadID] && savedOver(file.downloadID, now.downloadID)
			})
		}
		if at < 0 {
			continue
		}
		now := listing.files[at]
		t.open[i].DirectoryEntry = now
		t.known[now.downloadID] = true
		t.names[now.Name] = now.downloadID
	}
}

// close takes files out of the open notice.
func (t *arrivalTracker) close(which func(arrivedFile) bool) {
	t.open = slices.DeleteFunc(t.open, which)
}
