package workspace

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

// DesktopProjects uses the host's existing anchor validation and workspace
// setup. A marker is evidence for an offer, never a plugin or tool grant.
type DesktopProjects interface {
	DesktopTargets(source string) []DesktopTarget
	SetUpDesktopProject(ctx context.Context, source, path string, target DesktopTarget, verify func() bool) error
}

type DesktopTarget struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func (h *HTTPHandler) SetDesktopProjects(projects DesktopProjects, lock func() func()) {
	h.desktopProjects, h.desktopLock = projects, lock
}

type desktopFolder struct {
	Note       string   `json:"note"`
	Contents   []string `json:"contents,omitempty"`
	Count      int      `json:"count"`
	Empty      bool     `json:"empty,omitempty"`
	Protected  bool     `json:"protected,omitempty"`
	Incomplete bool     `json:"incomplete,omitempty"`
	Project    string   `json:"project,omitempty"`
	// Changed is the newest of the folder's own date, which moves when an entry
	// is added or removed, and its immediate entries' dates, which move when a
	// file there is edited. An edit deeper than that is not seen.
	Changed time.Time `json:"changed,omitzero"`
}

// Include managed, imported, anchored and linked roots and filesystem
// connections. Read the catalog once per review, not once per Desktop folder.
func (h *HTTPHandler) desktopProtected(root string) (map[string]bool, error) {
	catalog, ok := h.folderWorkspaceResolver.(interface{ List() ([]string, error) })
	if !ok {
		return nil, ErrSourceUnreadable
	}
	ids, err := catalog.List()
	if err != nil {
		return nil, err
	}
	protected := map[string]bool{}
	base := strings.ToLower(filesLocation(root))
	protect := func(p string) {
		if !filepath.IsAbs(p) {
			return
		}
		at := strings.ToLower(filesLocation(p))
		if at != base && isPathWithin(at, base) {
			rel, err := filepath.Rel(base, at)
			if err == nil {
				name, _, _ := strings.Cut(filepath.ToSlash(rel), "/")
				protected[name] = true
			}
		}
	}
	for _, id := range ids {
		ws, err := h.folderWorkspaceResolver.GetFolderWorkspace(id)
		if err != nil || ws == nil {
			return nil, ErrSourceUnreadable
		}
		if ws.Status == StatusTrashed {
			continue
		}
		protect(h.ownFolder(id))
		protect(ws.ProjectPath)
		for _, ref := range ws.DirectoryReferences {
			protect(ref.Path)
		}
		for _, binding := range ws.GetMCPBindings() {
			if isFilesystemBinding(binding) {
				for _, p := range extractFilesystemRootsFromBinding(binding) {
					protect(p)
				}
			}
		}
	}
	return protected, nil
}

// Read only immediate names. Empty means a successful *raw* zero-entry read:
// even a hidden file or an entry omitted by Files prevents a Trash offer.
func inspectDesktopFolder(root *os.Root, entry DirectoryEntry, protected bool, archives map[string]bool, remaining *int) *desktopFolder {
	if protected {
		return &desktopFolder{Protected: true, Note: "Protected · used by a workspace"}
	}
	incomplete := &desktopFolder{Incomplete: true, Note: "Could not check all contents. Review in Files."}
	if !entry.folderVerified || *remaining <= 0 {
		return incomplete
	}
	sub, err := openContainedDir(root, entry.Name)
	if err != nil {
		return incomplete
	}
	defer func() { _ = sub.Close() }()
	entries, partial, err := readDirectoryPage(sub)
	*remaining -= len(entries) + 1
	if err != nil || partial {
		return incomplete
	}
	f := &desktopFolder{Count: len(entries), Empty: len(entries) == 0, Changed: entry.ModTime.UTC()}
	for _, item := range entries {
		info, err := sub.Lstat(item.Name())
		if err != nil {
			return incomplete
		}
		// Finder rewrites its own view file when the folder is only looked at.
		if info.ModTime().After(f.Changed) && item.Name() != ".DS_Store" {
			f.Changed = info.ModTime().UTC()
		}
		if ContainedEntryExcluded(item.Name()) {
			continue
		}
		if len(f.Contents) < 12 {
			f.Contents = append(f.Contents, item.Name())
		}
		if marker, ok := folderdigest.MatchMarker(item.Name(), item.IsDir()); ok && (item.Type().IsRegular() || item.IsDir()) {
			f.Project = marker.Label
		}
	}
	if info, err := sub.Stat("."); err != nil || sourceVersion(info) != entry.Version {
		return incomplete
	}
	name := strings.ToLower(entry.Name)
	switch {
	case f.Project != "":
		f.Note = "Project · " + f.Project
	case f.Empty:
		f.Note = "Empty · review before sending to Trash"
	case name == "exports" || strings.HasPrefix(name, "exports ") || strings.HasPrefix(name, "exports-"):
		f.Note = "Move exports together, keeping the folder intact"
	case archives[name]:
		f.Note = "Possible extracted copy · compare with the archive in Files"
	default:
		f.Note = "Use this folder often? Keep it on Desktop."
	}
	return f
}

// On an explicit move preview and again on confirmation, check descendants
// without following links or opening files. Refuse an unreadable, excessive or
// changing tree or any nested workspace record, even an unregistered one.
func desktopTree(root *os.Root, name string) (string, error) {
	budget := 2000
	sum := sha256.New()
	enc := json.NewEncoder(sum)
	var visit func(*os.Root, string, int) error
	visit = func(parent *os.Root, child string, depth int) error {
		if depth > 12 {
			return ErrSourceUnreadable
		}
		dir, err := openContainedDir(parent, child)
		if err != nil {
			return err
		}
		defer func() { _ = dir.Close() }()
		entries, partial, err := readDirectoryPage(dir)
		budget -= len(entries)
		if err != nil || partial || budget < 0 {
			return ErrSourceUnreadable
		}
		for _, entry := range entries {
			info, err := dir.Lstat(entry.Name())
			if err != nil || strings.EqualFold(entry.Name(), WorkspaceConfigFile) || folderdigest.IsDataless(info) || info.Mode()&os.ModeSymlink != 0 {
				return ErrSourceUnreadable
			}
			if err := enc.Encode([]any{depth, entry.Name(), sourceVersion(info)}); err != nil {
				return err
			}
			if info.IsDir() {
				if err := visit(dir, entry.Name(), depth+1); err != nil {
					return err
				}
			}
		}
		return nil
	}
	if err := visit(root, name, 1); err != nil {
		return "", err
	}
	return hex.EncodeToString(sum.Sum(nil)), nil
}

func (h *HTTPHandler) desktopProject(ctx context.Context, ref DirectoryReference, id string, view desktopView, row desktopRow, req desktopRequest, expires int64) (map[string]string, error) {
	if row.Folder == nil || row.Folder.Project == "" || !view.Setup || h.desktopProjects == nil || (req.Target.ID != "" && !slices.Contains(view.Targets, req.Target)) {
		return nil, errDesktopChanged
	}
	approval := h.signLinked(ref, id, row.Name, "desktop-project", []any{req.Items, req.Target}, expires)
	if req.Approval == "" {
		return map[string]string{"approval": approval}, nil
	}
	if !hmac.Equal([]byte(req.Approval), []byte(approval)) {
		return nil, errDesktopChanged
	}
	verify := func() bool {
		fresh, witness, err := h.desktopSource(ref.WorkspaceID, ref.ID)
		if err != nil || fresh != ref || witness != id || time.Now().Unix() >= expires {
			return false
		}
		current, err := h.desktopSnapshot(ctx, ref, id, expires)
		if err != nil || !current.Setup || ctx.Err() != nil {
			return false
		}
		_, err = desktopSelection(current, req)
		return err == nil
	}
	path := filepath.Join(ref.Path, row.Name)
	if err := h.desktopProjects.SetUpDesktopProject(ctx, ref.WorkspaceID, path, req.Target, verify); err != nil {
		return nil, refuse(http.StatusConflict, "Could not set up this project. Check the workspace name and folder, then review again.")
	}
	return map[string]string{"message": "Workspace connected. The project stays on Desktop."}, nil
}
