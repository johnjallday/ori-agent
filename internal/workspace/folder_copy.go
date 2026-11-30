package workspace

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

const copyEntryLimit = 1000
const copyDepthLimit = 32
const copyByteLimit = 100 << 20

var errCopyConflict = errors.New("an item with this folder name already exists in Files; nothing was overwritten or merged")
var errCopyChanged = errors.New("the folder or destination changed; preview the copy again")

type copyItem struct {
	Path      string
	Directory bool
	Version   SourceVersion
}
type copyInventory struct {
	Entries []copyItem
	Files   int
	Bytes   int64
}

func validCopyName(name string) bool {
	return filepath.IsLocal(name) && name != "." && !strings.ContainsAny(name, `/\`) && utf8.ValidString(name) && strings.IndexFunc(name, unicode.IsControl) < 0 && strings.TrimSpace(name) == name && !ContainedEntryExcluded(name)
}

// Pin each directory before listing it. Never use a recursive path walk that
// could traverse a replacement link. Bound the directory read itself.
func (m *copyInventory) scan(ctx context.Context, dir *os.Root, rel string, depth int) error {
	if depth > copyDepthLimit {
		return fmt.Errorf("the folder exceeds %d levels", copyDepthLimit)
	}
	f, err := dir.Open(".")
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	before, err := f.Stat()
	if err != nil {
		return err
	}
	m.Entries = append(m.Entries, copyItem{rel, true, sourceVersion(before)})
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		names, err := f.Readdirnames(32)
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		for _, name := range names {
			if len(m.Entries) >= copyEntryLimit {
				return fmt.Errorf("the folder exceeds %d entries", copyEntryLimit)
			}
			p := filepath.Join(rel, name)
			if !validCopyName(name) {
				return fmt.Errorf("cannot copy %q: hidden, reserved, or unsupported name; nothing was skipped", p)
			}
			info, err := dir.Lstat(name)
			if err != nil {
				return err
			}
			v := sourceVersion(info)
			if v.Placeholder || v.Identity == "" {
				return fmt.Errorf("cannot read %q locally", p)
			}
			if info.IsDir() {
				child, err := openContainedDir(dir, name)
				if err != nil {
					return fmt.Errorf("cannot copy %q: %w", p, err)
				}
				err = m.scan(ctx, child, p, depth+1)
				_ = child.Close()
				if err != nil {
					return err
				}
				continue
			}
			if !info.Mode().IsRegular() || v.Links != 1 {
				return fmt.Errorf("cannot copy %q: linked and special files are not copied", p)
			}
			if v.Bytes > copyByteLimit-m.Bytes {
				return errors.New("the folder exceeds the 100 MiB copy limit")
			}
			m.Bytes += v.Bytes
			m.Files++
			m.Entries = append(m.Entries, copyItem{p, false, v})
		}
	}
	after, err := f.Stat()
	if err != nil || sourceVersion(before) != sourceVersion(after) {
		return errCopyChanged
	}
	return nil
}

func inspectCopy(ctx context.Context, src string) (copyInventory, [32]byte, error) {
	var m copyInventory
	var digest [32]byte
	info, err := os.Lstat(src) // #nosec G304 G703 -- server-resolved folder selection, never a client path
	if err != nil || !info.IsDir() || !validCopyName(filepath.Base(src)) {
		return m, digest, errors.New("select a non-hidden local folder, not a link or filesystem root")
	}
	root, err := os.OpenRoot(src)
	if err != nil {
		return m, digest, err
	}
	defer func() { _ = root.Close() }()
	if opened, err := root.Stat("."); err != nil || !os.SameFile(info, opened) {
		return m, digest, errCopyChanged
	}
	if err = m.scan(ctx, root, "", 1); err != nil {
		return m, digest, err
	}
	sort.Slice(m.Entries, func(i, j int) bool { return m.Entries[i].Path < m.Entries[j].Path })
	b, err := json.Marshal(m.Entries)
	return m, sha256.Sum256(b), err
}

// Destination comes from the registered workspace beneath the configured Ori
// Workspaces root. Refuse even an in-root symlink in that relative location.
func (h *HTTPHandler) copyDestination(id, src string) (*os.Root, error) {
	store, ok := h.folderResolver.(*FileStore)
	if !ok {
		return nil, errors.New("managed workspace storage is unavailable")
	}
	ws, err := store.GetFolderWorkspace(id)
	if err != nil || ws.ID != id || ws.Shape() != ShapeManaged || ws.Status != StatusActive {
		return nil, errors.New("copy is only available for active workspaces stored in Ori Workspaces")
	}
	path, err := store.GetFolderPath(id)
	if err != nil {
		return nil, err
	}
	base := store.BasePath()
	rel, err := filepath.Rel(base, filepath.Join(path, FilesDir))
	if err != nil || !filepath.IsLocal(rel) {
		return nil, errors.New("the destination is outside Ori Workspaces")
	}
	base, err = filepath.EvalSymlinks(base)
	if err != nil {
		return nil, err
	}
	dest := filepath.Join(base, rel)
	source, err := filepath.EvalSymlinks(src)
	if err != nil {
		return nil, err
	}
	if isPathWithin(dest, source) || isPathWithin(source, dest) {
		return nil, errors.New("choose a folder outside the destination Files tree")
	}
	root, err := os.OpenRoot(base)
	if err != nil {
		return nil, err
	}
	for _, name := range strings.Split(rel, string(filepath.Separator)) {
		info, err := root.Lstat(name)
		if err != nil || !info.IsDir() {
			_ = root.Close()
			return nil, errCopyChanged
		}
		next, err := root.OpenRoot(name)
		_ = root.Close()
		if err != nil {
			return nil, err
		}
		root = next
		if current, err := root.Stat("."); err != nil || !os.SameFile(info, current) {
			_ = root.Close()
			return nil, errCopyChanged
		}
	}
	name := filepath.Base(src)
	if _, err := root.Lstat(name); !errors.Is(err, os.ErrNotExist) {
		_ = root.Close()
		if err != nil {
			return nil, err
		}
		return nil, errCopyConflict
	}
	// A missing attachment or folder can still claim a name in Ori's Files tree.
	claims := func(p string) bool {
		top, _, _ := strings.Cut(filepath.ToSlash(p), "/")
		return strings.EqualFold(top, name)
	}
	for _, folder := range ws.Folders {
		if claims(folder.Path) {
			_ = root.Close()
			return nil, errCopyConflict
		}
	}
	for _, a := range ws.Attachments {
		if a.File != nil && claims(extractAttachmentRelativePath(id, a.File)) {
			_ = root.Close()
			return nil, errCopyConflict
		}
	}
	return root, nil
}

func stageCopy(ctx context.Context, root *os.Root, src string, m copyInventory, verify func() error) error {
	stage := ".ori-copy-" + uuid.NewString()
	if err := root.Mkdir(stage, 0700); err != nil {
		return err
	}
	published := false
	defer func() {
		if !published {
			_ = root.RemoveAll(stage)
		}
	}()
	temp, err := root.OpenRoot(stage)
	if err != nil {
		return err
	}
	defer func() { _ = temp.Close() }()
	for _, item := range m.Entries[1:] {
		if err = ctx.Err(); err != nil {
			return err
		}
		if item.Directory {
			if err = temp.Mkdir(item.Path, 0750); err != nil {
				return err
			}
			continue
		}
		data, err := ReadVersionedFile(src, filepath.ToSlash(item.Path), max(1, item.Version.Bytes), m.Entries[0].Version.Identity, item.Version)
		if err != nil {
			return fmt.Errorf("could not copy %q: %w", item.Path, err)
		}
		f, err := temp.OpenFile(item.Path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		_, writeErr := f.Write(data.Data)
		closeErr := f.Close()
		if err = errors.Join(writeErr, closeErr); err != nil {
			return err
		}
	}
	if err = verify(); err != nil {
		return err
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	parent, err := root.Open(".")
	if err != nil {
		return err
	}
	defer func() { _ = parent.Close() }()
	err = publishFolderCopy(parent, stage, filepath.Base(src))
	published = err == nil
	if errors.Is(err, os.ErrExist) {
		return errCopyConflict
	}
	return err
}
