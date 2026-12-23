// Package chromefolder keeps Downloads for Ori, the Chrome extension Ori
// carries, as one folder in Ori's data directory. Chrome loads an unpacked
// extension from its folder each time it starts, so the folder keeps its place
// and is only ever replaced whole: a stop at any moment leaves the old copy or
// the new one, never parts of both.
package chromefolder

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Name is the folder in Ori's data directory. The data directory can be the
// person's home (a sandbox), so it is a name no folder of theirs would have.
const Name = "downloads-for-ori-chrome-extension"

const (
	manifestName = "manifest.json"
	// staging folders hold a copy being written, or the one just replaced.
	stagingPrefix = "." + Name + "."
	// A staging folder this old belongs to a run that stopped in the middle.
	stagingAge = time.Hour
	// maxManifest bounds what is read of a file somebody else may have put there.
	maxManifest = 64 << 10
)

// ErrOccupied: something other than a plain folder is at the path. Ori never
// replaces it and never writes through it.
var ErrOccupied = errors.New("something else is at the extension's folder")

// ErrNewer: a newer Ori's copy is there with a file missing. Only an Ori that
// carries that version can make it whole; this one never takes it back.
var ErrNewer = errors.New("a newer copy of the extension is missing files")

// Folder is the extension's place on this Mac.
type Folder struct {
	path     string
	files    map[string][]byte
	manifest manifest
	exchange func(a, b string) error
	mu       sync.Mutex // one write at a time
}

type manifest struct {
	Version   string `json:"version"`
	Key       string `json:"key"` // fixes the extension's ID
	Options   string `json:"options_page"`
	OptionsUI struct {
		Page string `json:"page"`
	} `json:"options_ui"`
	Background struct {
		Worker string `json:"service_worker"`
	} `json:"background"`

	version [4]int
}

// New describes the folder in dataDir for the files Ori carries. It touches
// nothing on disk.
func New(dataDir string, carried fs.FS) (*Folder, error) {
	if dataDir == "" {
		return nil, errors.New("no data directory")
	}
	entries, err := fs.ReadDir(carried, ".")
	if err != nil {
		return nil, err
	}
	f := &Folder{path: filepath.Join(dataDir, Name), files: map[string][]byte{}, exchange: exchange}
	for _, entry := range entries {
		if f.files[entry.Name()], err = fs.ReadFile(carried, entry.Name()); err != nil {
			return nil, err
		}
	}
	if f.manifest, err = parseManifest(f.files[manifestName]); err != nil {
		return nil, fmt.Errorf("carried extension: %w", err)
	}
	return f, nil
}

// Path is the folder when Chrome can load it, and "" otherwise. It only reads:
// a manifest and whether the files are there.
func (f *Folder) Path() string {
	if f == nil || !plainFolder(f.path) {
		return ""
	}
	if on, err := f.onDisk(); err != nil || !f.complete(on) {
		return ""
	}
	return f.path
}

// Ensure makes the folder whole and returns its path: the person asked for it.
// A copy newer than Ori's own is left as it is, so an older Ori never takes the
// folder back. The path comes with ErrOccupied and ErrNewer too.
func (f *Folder) Ensure() (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch _, err := os.Lstat(f.path); {
	case errors.Is(err, fs.ErrNotExist):
	case err != nil:
		return "", err
	case !plainFolder(f.path):
		return f.path, ErrOccupied
	default:
		if on, err := f.onDisk(); err == nil {
			switch compare(on.version, f.manifest.version) {
			case 1:
				if !f.complete(on) {
					return f.path, ErrNewer
				}
				return f.path, nil
			case 0:
				if f.same() {
					return f.path, nil
				}
			}
		}
	}
	if err := f.write(); err != nil {
		return "", err
	}
	return f.path, nil
}

// Update brings a folder that is already there up to the copy Ori carries when
// that is newer, and says whether it did. It never makes the folder, and leaves
// alone anything whose manifest it cannot read as this extension's.
func (f *Folder) Update() (bool, error) {
	if f == nil {
		return false, nil
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sweep()
	if !plainFolder(f.path) {
		return false, nil
	}
	on, err := f.onDisk()
	if err != nil || compare(on.version, f.manifest.version) >= 0 {
		return false, nil
	}
	return true, f.write()
}

// write puts a full copy beside the folder and exchanges the two in one step.
// What the folder held goes with the old copy: a file Ori doesn't carry may be
// one an earlier version shipped. Callers hold mu and know that what is at the
// path is a plain folder or nothing.
func (f *Folder) write() error {
	parent := filepath.Dir(f.path)
	if err := os.MkdirAll(parent, 0o750); err != nil {
		return err
	}
	f.sweep()
	staging, err := os.MkdirTemp(parent, stagingPrefix)
	if err != nil {
		return err
	}
	// After the exchange this is the old copy. RemoveAll follows no link.
	defer func() { _ = os.RemoveAll(staging) }()
	for name, data := range f.files {
		if err := writeSynced(filepath.Join(staging, name), data); err != nil {
			return err
		}
	}
	if err := syncDir(staging); err != nil {
		return err
	}
	if _, err := os.Lstat(f.path); errors.Is(err, fs.ErrNotExist) {
		err = os.Rename(staging, f.path) // refused by a file or link that came since
		if err != nil {
			return err
		}
	} else if err != nil {
		return err
	} else if err := f.exchange(staging, f.path); err != nil {
		return err
	}
	return syncDir(parent)
}

// sweep removes what a run that stopped in the middle left beside the folder.
func (f *Folder) sweep() {
	parent := filepath.Dir(f.path)
	entries, err := os.ReadDir(parent)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), stagingPrefix) {
			continue
		}
		if info, err := entry.Info(); err == nil && time.Since(info.ModTime()) > stagingAge {
			_ = os.RemoveAll(filepath.Join(parent, entry.Name()))
		}
	}
}

// onDisk reads the folder's manifest, an error unless it is this extension's.
func (f *Folder) onDisk() (manifest, error) {
	data, err := readPlain(filepath.Join(f.path, manifestName), maxManifest)
	if err != nil {
		return manifest{}, err
	}
	on, err := parseManifest(data)
	if err == nil && on.Key != f.manifest.Key {
		err = errors.New("another extension's manifest")
	}
	return on, err
}

// complete says every file the copy needs is there. Of Ori's own version that
// is each file Ori carries; of another, the ones its manifest names.
func (f *Folder) complete(on manifest) bool {
	var needs []string
	for _, name := range []string{on.Background.Worker, on.Options, on.OptionsUI.Page} {
		if name != "" {
			needs = append(needs, name)
		}
	}
	if compare(on.version, f.manifest.version) == 0 {
		needs = needs[:0]
		for name := range f.files {
			needs = append(needs, name)
		}
	}
	for _, name := range needs {
		if !filepath.IsLocal(name) {
			return false
		}
		if info, err := os.Lstat(filepath.Join(f.path, name)); err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
			return false
		}
	}
	return true
}

// same says the folder holds Ori's files byte for byte.
func (f *Folder) same() bool {
	for name, want := range f.files {
		got, err := readPlain(filepath.Join(f.path, name), int64(len(want)))
		if err != nil || string(got) != string(want) {
			return false
		}
	}
	return true
}

func plainFolder(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && info.IsDir()
}

// readPlain reads a regular file of at most limit bytes, never through a link.
func readPlain(path string, limit int64) ([]byte, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > limit {
		return nil, errors.New("not a plain file of the expected size")
	}
	return os.ReadFile(path) // #nosec G304 -- fixed names in Ori's own folder, checked above
}

func writeSynced(path string, data []byte) error {
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600) // #nosec G304 -- carried names in a folder just made here
	if err != nil {
		return err
	}
	_, err = file.Write(data)
	return errors.Join(err, file.Sync(), file.Close())
}

func syncDir(path string) error {
	dir, err := os.Open(path) // #nosec G304 -- Ori's data directory or a folder just made in it
	if err != nil {
		return err
	}
	return errors.Join(dir.Sync(), dir.Close())
}

func parseManifest(data []byte) (manifest, error) {
	var out manifest
	if err := json.Unmarshal(data, &out); err != nil {
		return out, err
	}
	var err error
	out.version, err = parseVersion(out.Version)
	return out, err
}

// parseVersion reads a version as Chrome does: one to four numbers with dots
// between them, a missing one being 0.
func parseVersion(text string) (out [4]int, err error) {
	parts := strings.Split(text, ".")
	if len(parts) > len(out) {
		return out, fmt.Errorf("version %q", text)
	}
	for i, part := range parts {
		number, err := strconv.ParseUint(part, 10, 16)
		if err != nil {
			return out, fmt.Errorf("version %q", text)
		}
		out[i] = int(number)
	}
	return out, nil
}

func compare(a, b [4]int) int {
	for i := range a {
		if a[i] != b[i] {
			if a[i] > b[i] {
				return 1
			}
			return -1
		}
	}
	return 0
}
