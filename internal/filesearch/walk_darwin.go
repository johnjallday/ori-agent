//go:build darwin

package filesearch

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
	"golang.org/x/sys/unix"
)

const dirFlags = unix.O_RDONLY | unix.O_DIRECTORY | unix.O_NOFOLLOW_ANY | unix.O_CLOEXEC | unix.O_NONBLOCK

func witness(st *unix.Stat_t) string {
	return fmt.Sprintf("%d:%d:%d:%d", st.Dev, st.Ino, st.Btim.Sec, st.Btim.Nsec)
}
func eligible(st *unix.Stat_t) bool {
	return st.Ino != 0 && st.Btim.Sec != 0 && st.Flags&(unix.SF_DATALESS|unix.UF_HIDDEN) == 0
}
func openDirectory(path string) (*os.File, unix.Stat_t, error) {
	var st unix.Stat_t
	// #nosec G304 G703 -- host-selected root or a checked child; Darwin refuses symlinks in every component.
	fd, err := unix.Open(path, dirFlags, 0)
	if err != nil {
		return nil, st, ErrUnavailable
	}
	f := os.NewFile(uintptr(fd), path)
	if err = unix.Fstat(fd, &st); err != nil || !eligible(&st) {
		_ = f.Close()
		return nil, st, ErrUnavailable
	}
	return f, st, nil
}

// A directory born after a legacy reference cannot be its original target.
// Older birth time alone is not proof; legacy links need explicit verification.
func rootExistedAt(path, identity string, at time.Time) bool {
	f, st, err := openDirectory(path)
	if err != nil {
		return false
	}
	defer func() { _ = f.Close() }()
	w, err := pinnedRoot(f, &st)
	return err == nil && w == identity && !time.Unix(st.Btim.Sec, st.Btim.Nsec).After(at)
}

func rootWitness(path string) (string, error) {
	f, st, err := openDirectory(path)
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	// A volume can be mounted below a user folder as well as /Volumes.
	var parent unix.Stat_t
	if unix.Stat(filepath.Dir(path), &parent) != nil || parent.Dev != st.Dev {
		return "", ErrRoot
	}
	return pinnedRoot(f, &st)
}

// A direct pick must not bypass a denial that would prune an ancestor
// during traversal. Check only directory attributes and the workspace marker.
func eligibleSelection(path, home, identity string) bool {
	if strings.HasPrefix(path, "/Volumes/") && !strings.HasPrefix(identity, "vol-") {
		return false // not a fallback directory on the boot disk
	}
	for p := path; p != home && p != "/Volumes" && p != "/Users/Shared"; p = filepath.Dir(p) {
		if p == "/" || workspace.ContainedEntryExcluded(filepath.Base(p)) {
			return false
		}
		dir, _, err := openDirectory(p)
		if err != nil {
			return false
		}
		ok := libraryDirectory(dir)
		_ = dir.Close()
		if !ok {
			return false
		}
	}
	w, err := rootWitness(path)
	return err == nil && w == identity
}

func pinnedRoot(f *os.File, st *unix.Stat_t) (string, error) {
	var fs unix.Statfs_t
	if unix.Fstatfs(int(f.Fd()), &fs) != nil || fs.Flags&unix.MNT_LOCAL == 0 || strings.TrimRight(string(fs.Fstypename[:]), "\x00") != "apfs" {
		return "", ErrUnavailable
	}
	// Keep existing boot-volume grants and workspace witnesses byte-for-byte.
	// A removable device number may be reused or change on reconnect. For
	// other mounts require a UUID from the pinned descriptor, not its name.
	mount := strings.TrimRight(string(fs.Mntonname[:]), "\x00")
	if mount == "/" || mount == "/System/Volumes/Data" {
		return witness(st), nil
	}
	id := volumeUUID(int(f.Fd()))
	if id == "" {
		return "", ErrUnavailable
	}
	return objectWitness("vol-"+id, st), nil
}

func objectWitness(root string, st *unix.Stat_t) string {
	if !strings.HasPrefix(root, "vol-") {
		return witness(st)
	}
	volume, _, _ := strings.Cut(root, ":")
	return fmt.Sprintf("%s:%d:%d:%d", volume, st.Ino, st.Btim.Sec, st.Btim.Nsec)
}

// A missing external root is not proof of deletion. A visible replacement,
// inaccessible directory, or policy denial is not an offline drive either.
func disconnected(v Source) bool {
	if !strings.HasPrefix(v.witness, "vol-") {
		return false
	}
	_, err := os.Lstat(v.root)
	if !os.IsNotExist(err) {
		return false
	}
	// Only a missing mount is offline. A missing folder on a still-mounted
	// disk is unavailable; do not imply that reconnecting will recover it.
	for p := filepath.Dir(v.root); ; p = filepath.Dir(p) {
		var fs unix.Statfs_t
		err := unix.Statfs(p, &fs)
		if err == nil {
			mount := strings.TrimRight(string(fs.Mntonname[:]), "\x00")
			return mount == "/" || mount == "/System/Volumes/Data"
		}
		if !os.IsNotExist(err) || p == filepath.Dir(p) {
			return false
		}
	}
}

type directory struct {
	rel, chain string
	depth      int
}

// Verify every indexed ancestor including the root, independently of whether a
// path beneath a renamed/replaced parent happens to have the same spelling.
func verifyChain(v Source, d directory) bool {
	return verifyDirectory(v, d, false)
}
func libraryDirectory(dir *os.File) bool {
	var record unix.Stat_t
	return errors.Is(unix.Fstatat(int(dir.Fd()), workspace.WorkspaceConfigFile, &record, unix.AT_SYMLINK_NOFOLLOW), unix.ENOENT)
}

// BlockedAncestor identifies the first invalid directory after a failed
// file check. Check only the stored relative chain, never list its siblings.
func (a AwayRoot) BlockedAncestor(file AwayFile) string {
	if !filepath.IsLocal(file.Path) || filepath.Clean(file.Path) != file.Path {
		return ""
	}
	parts := strings.Split(file.Path, "/")
	chain := strings.Split(file.Chain, "/")
	if len(parts) != len(chain) || len(parts) > 33 || chain[0] != a.Witness {
		return ""
	}
	for i := 1; i < len(parts); i++ {
		d := directory{rel: strings.Join(parts[:i], "/"), chain: strings.Join(chain[:i+1], "/"), depth: i}
		if !verifyDirectory(a.source(), d, true) {
			return d.rel
		}
	}
	return ""
}

func verifyDirectory(v Source, d directory, library bool) bool {
	return verifyPinnedDirectory(v, d, library, nil)
}

// External object witnesses use a volume UUID instead of a reusable device
// number. Also compare the open descriptor's device with the verified root
// so an intervening mount cannot borrow that UUID.
func verifyPinnedDirectory(v Source, d directory, library bool, pin *unix.Stat_t) bool {
	parts := strings.Split(d.chain, "/")
	names := strings.Split(d.rel, "/")
	p := v.root
	if len(parts) != d.depth+1 || d.depth > 0 && len(names) != d.depth {
		return false
	}
	var dev int32
	for i, w := range parts {
		if i > 0 {
			p = filepath.Join(p, names[i-1])
		}
		f, st, e := openDirectory(p)
		if e != nil {
			return false
		}
		got := objectWitness(v.witness, &st)
		if i == 0 {
			dev = st.Dev
			got, e = pinnedRoot(f, &st)
		}
		allowed := !library || libraryDirectory(f)
		_ = f.Close()
		if e != nil || dev != st.Dev || (pin != nil && pin.Dev != dev) || got != w || !allowed {
			return false
		}
	}
	return true
}
func walk(ctx context.Context, v Source, publish func([]entry) error) error {
	return walkExcept(ctx, v, nil, false, publish)
}

func walkExcept(ctx context.Context, v Source, excluded []string, library bool, publish func([]entry) error) error {
	return walkFrom(ctx, v, excluded, library, publish, directory{chain: v.witness}, nil)
}

func walkAway(ctx context.Context, v Source, excluded []string, away *awayWalk, publish func([]entry) error) error {
	return walkFrom(ctx, v, excluded, true, publish, directory{chain: v.witness}, away)
}

// Away streams to a private staging table instead of accumulating the
// bounded search snapshot. Walk depth-first to bound open directories and
// memory by depth rather than dropping the tail of a large directory.
func walkFrom(ctx context.Context, v Source, excluded []string, library bool, publish func([]entry) error, start directory, away *awayWalk) error {
	q := []directory{start}
	seen, dirs, files, bytes := 0, 1, 0, 0
	var incomplete error
	first := true
	for len(q) > 0 {
		if err := ctx.Err(); err != nil {
			return err
		}
		if away != nil && !away.current() {
			return ErrLink
		}
		d := q[0]
		q = q[1:]
		if !verifyChain(v, d) {
			if d.depth == 0 {
				return ErrUnavailable
			}
			incomplete = ErrMissing
			continue
		}
		dir, st, err := openDirectory(filepath.Join(v.root, d.rel))
		if err != nil {
			if d.depth == 0 {
				return ErrUnavailable
			}
			incomplete = errUnreadable
			continue
		}
		// Inspect pinned directory entries only. ReadDir batches bound memory in a flat directory.
		err = func() error {
			defer func() { _ = dir.Close() }()
			if library && d.depth > 0 {
				var marker unix.Stat_t
				if unix.Fstatat(int(dir.Fd()), workspace.WorkspaceConfigFile, &marker, unix.AT_SYMLINK_NOFOLLOW) == nil {
					return nil
				}
			}
			if objectWitness(v.witness, &st) != lastWitness(d.chain) || library && !verifyDirectory(v, d, true) {
				return ErrMissing
			}
			batch := make([]entry, 0, 64)
			last := time.Now()
			flush := func() error {
				if len(batch) == 0 {
					return nil
				}
				if !verifyDirectory(v, d, library) {
					return ErrMissing
				}
				if err := publish(batch); err != nil {
					return err
				}
				batch = batch[:0]
				last = time.Now()
				first = false
				return nil
			}
			for {
				if err := ctx.Err(); err != nil {
					return err
				}
				if away != nil {
					if !away.current() {
						return ErrLink
					}
					if !verifyPinnedDirectory(v, d, true, &st) {
						return ErrMissing
					}
				}
				names, readErr := dir.Readdirnames(64)
				for _, name := range names {
					if err := ctx.Err(); err != nil {
						return err
					}
					seen++
					if away == nil && seen > 50000 {
						return ErrLimit
					}
					if strings.HasPrefix(name, ".") || library && workspace.ContainedEntryExcluded(name) {
						continue
					}
					if !goodName(name) || len(name) > 255 {
						incomplete = ErrLimit
						continue
					}
					rel := filepath.Join(d.rel, name)
					if excludedPath(rel, excluded) || (away != nil && away.include != nil && !away.include(rel)) {
						continue
					}
					if len(rel) > 4096 {
						incomplete = ErrLimit
						continue
					}
					var child unix.Stat_t
					if unix.Fstatat(int(dir.Fd()), name, &child, unix.AT_SYMLINK_NOFOLLOW) != nil {
						incomplete = errUnreadable
						continue
					}
					if child.Dev != st.Dev || !eligible(&child) {
						if away != nil && child.Flags&unix.SF_DATALESS != 0 {
							away.unavailable++
						}
						continue
					}
					switch child.Mode & unix.S_IFMT {
					case unix.S_IFDIR:
						if skipDirectory(name) || (away != nil && away.enter != nil && !away.enter(rel, objectWitness(v.witness, &child))) {
							continue
						}
						if d.depth >= 32 || (away == nil && dirs >= 4096) {
							incomplete = ErrLimit
							continue
						}
						dirs++
						next := directory{rel: rel, chain: d.chain + "/" + objectWitness(v.witness, &child), depth: d.depth + 1}
						if away == nil {
							q = append(q, next)
							continue
						}
						if e := walkFrom(ctx, v, excluded, library, publish, next, away); e != nil {
							if !errors.Is(e, ErrLimit) && !errors.Is(e, ErrMissing) && !errors.Is(e, errUnreadable) {
								return e
							}
							incomplete = e
						}
						if !away.current() {
							return ErrLink
						}
					case unix.S_IFREG:
						if child.Nlink != 1 {
							continue
						}
						r := regularEntry(dir, rel, d.chain, &child)
						bytes += len(rel) + len(name) + len(folded(name)) + len(r.witness) + len(d.chain) + 96
						files++
						if away == nil && (files > 25000 || bytes > 16<<20) {
							return ErrLimit
						}
						batch = append(batch, r)
						if first || len(batch) == 64 || time.Since(last) >= 50*time.Millisecond {
							if e := flush(); e != nil {
								return e
							}
						}
					}
				}
				if readErr != nil {
					if !errors.Is(readErr, io.EOF) {
						if d.depth == 0 {
							return ErrUnavailable
						}
						incomplete = errUnreadable
					}
					return flush()
				}
			}
		}()
		if errors.Is(err, ErrMissing) {
			incomplete = ErrMissing
			continue
		}
		if err != nil {
			return err
		}
	}
	return incomplete
}
func lastWitness(s string) string { return s[strings.LastIndex(s, "/")+1:] }
