//go:build darwin

package filesearch

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/johnjallday/ori-agent/internal/fileparser"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"golang.org/x/sys/unix"
)

// Check the entire saved chain and the same open descriptor before and after
// reading. A renamed directory, hard link, download placeholder or replacement
// is never authority to open a new object at a formerly approved path.
func libraryRead(v Source, f libraryFile, contents bool) ([]byte, int64, error) {
	return libraryReadContext(context.Background(), v, f, contents)
}

func libraryReadContext(ctx context.Context, v Source, f libraryFile, contents bool) ([]byte, int64, error) {
	if ctx.Err() != nil {
		return nil, 0, ctx.Err()
	}
	depth := strings.Count(f.Path, "/")
	d := directory{filepath.Dir(f.Path), f.Chain, depth}
	rel, pathErr := workspace.ContainedRelativePath(f.Path)
	if pathErr != nil || rel != f.Path || !filepath.IsLocal(f.Path) || filepath.Clean(f.Path) != f.Path || depth > 32 || strings.Count(f.Chain, "/") != depth || strings.Split(f.Chain, "/")[0] != v.witness || !verifyDirectory(v, d, true) {
		return nil, 0, ErrMissing
	}
	flags := unix.O_EVTONLY
	if contents {
		flags = unix.O_RDONLY
	}
	path := filepath.Join(v.root, f.Path)
	// #nosec G304 G703 -- stored relative path under checked APFS ancestors; no symlinks in any component.
	fd, err := unix.Open(path, flags|unix.O_NOFOLLOW_ANY|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, 0, ErrMissing
	}
	file := os.NewFile(uintptr(fd), path)
	defer func() { _ = file.Close() }()
	var st unix.Stat_t
	matches := func() bool {
		return unix.Fstat(fd, &st) == nil && eligible(&st) && st.Mode&unix.S_IFMT == unix.S_IFREG && st.Nlink == 1 &&
			fmt.Sprintf("%s:%d:%d", objectWitness(v.witness, &st), st.Mode, st.Size) == f.Witness && st.Mtim.Nano() == f.Modified &&
			(f.Changed == 0 || st.Ctim.Nano() == f.Changed)
	}
	if !matches() || (strings.HasPrefix(v.witness, "vol-") && !verifyPinnedDirectory(v, d, true, &st)) {
		return nil, 0, ErrMissing
	}
	changed := st.Ctim.Nano()
	if !contents {
		return nil, changed, nil
	}
	if st.Mode&0111 != 0 || st.Size < 0 || st.Size > fileparser.LibraryFileBytes {
		return nil, 0, ErrUnavailable
	}
	data, err := io.ReadAll(io.LimitReader(interruptible{ctx, file}, fileparser.LibraryFileBytes+1))
	var live unix.Stat_t
	if err != nil || !matches() || int64(len(data)) != st.Size || st.Ctim.Nano() != changed || !verifyDirectory(v, d, true) || unix.Lstat(path, &live) != nil || witness(&live) != witness(&st) {
		return nil, 0, ErrMissing
	}
	return data, changed, nil
}

// Do not issue another disk read after the Mac becomes busy or the owner returns.
type interruptible struct {
	ctx  context.Context
	file *os.File
}

func (r interruptible) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.file.Read(p[:min(len(p), 64<<10)])
}
