package filesearch

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/johnjallday/ori-agent/internal/platform"
	"golang.org/x/sys/unix"
)

// File identity survives name, mode, length and mtime changes. The full
// witness (including mode and size) is still required for desktop dispatch.
func fileIdentity(w string) string {
	parts := strings.Split(w, ":")
	if len(parts) != 6 {
		return ""
	}
	return strings.Join(parts[:4], ":")
}

func indexedReader(name, witness string) string {
	parts := strings.Split(witness, ":")
	if len(parts) != 6 {
		return ""
	}
	mode, err := strconv.ParseUint(parts[4], 10, 16)
	if err != nil || mode&0111 != 0 {
		return ""
	}
	return platform.ReviewDocumentViewer(name)
}

func regularEntry(dir *os.File, rel, chain string, st *unix.Stat_t) entry {
	name := filepath.Base(rel)
	return entry{relative: rel, name: name, chain: chain, modified: st.Mtim.Nano(), witness: fmt.Sprintf("%s:%d:%d", objectWitness(chain, st), st.Mode, st.Size), downloaded: downloadDate(int(dir.Fd()), name, st)}
}

// Only a negative lookup in a readable, pinned parent can establish that a
// leaf vanished. Permission errors and disconnected volumes are not removal.
func confirmedMissing(v Source, rel string) bool {
	if !allowedRelative(rel) {
		return false
	}
	dir, _, err := openDirectory(filepath.Join(v.root, filepath.Dir(rel)))
	if err != nil {
		return false
	}
	defer func() { _ = dir.Close() }()
	var st unix.Stat_t
	return unix.Fstatat(int(dir.Fd()), filepath.Base(rel), &st, unix.AT_SYMLINK_NOFOLLOW) == unix.ENOENT
}

// inspect walks *only* the named components, never a directory listing.
// Check ancestors before inspecting the leaf and again after pinning it.
func inspect(v Source, rel string) (entry, bool) {
	if !allowedRelative(rel) {
		return entry{}, false
	}
	parts := strings.Split(rel, "/")
	d := directory{chain: v.witness}
	var dev int32
	for i, name := range parts {
		dir, st, err := openDirectory(filepath.Join(v.root, d.rel))
		if err != nil {
			return entry{}, false
		}
		if i == 0 {
			dev = st.Dev
		}
		if st.Dev != dev || objectWitness(v.witness, &st) != lastWitness(d.chain) {
			_ = dir.Close()
			return entry{}, false
		}
		var child unix.Stat_t
		if unix.Fstatat(int(dir.Fd()), name, &child, unix.AT_SYMLINK_NOFOLLOW) != nil || child.Dev != dev || !eligible(&child) {
			_ = dir.Close()
			return entry{}, false
		}
		if i == len(parts)-1 {
			defer func() { _ = dir.Close() }()
			if child.Mode&unix.S_IFMT != unix.S_IFREG || child.Nlink != 1 {
				return entry{}, false
			}
			r := regularEntry(dir, rel, d.chain, &child)
			return r, verifyChain(v, d)
		}
		_ = dir.Close()
		if child.Mode&unix.S_IFMT != unix.S_IFDIR {
			return entry{}, false
		}
		d.rel = filepath.Join(d.rel, name)
		d.depth++
		d.chain += "/" + objectWitness(v.witness, &child)
	}
	return entry{}, false
}
