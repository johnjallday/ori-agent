package personalassistanthttp

import (
	"crypto/sha256"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/durable"
	"github.com/johnjallday/ori-agent/internal/folderpath"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/platform"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const memoryDirectory = "Ori Memory"
const memoryFile = "About me.md"

// The one-use confirmation binds the directory identity and exactly the
// selected revisions. No path, content or permission survives a restart.
type memoryDestination struct {
	user, path string
	dir        os.FileInfo
	revisions  []personalassistant.MemorySelection
	digest     [32]byte
	expires    time.Time
}

type memoryFolders struct {
	mu            sync.Mutex
	pending       map[string]memoryDestination
	workspaceRoot func() string
}

func (h *Handler) SetMemoryFolderRoot(root func() string) {
	h.exports = &memoryFolders{workspaceRoot: root, pending: make(map[string]memoryDestination)}
}

func (f *memoryFolders) check(path string) (folderpath.Checked, error) {
	guards := folderpath.DefaultRootGuards()
	guards.WorkspaceRoot = f.workspaceRoot()
	return folderpath.Check(path, guards)
}

func (f *memoryFolders) issue(dest memoryDestination) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	for id, old := range f.pending {
		if time.Now().After(old.expires) {
			delete(f.pending, id)
		}
	}
	if len(f.pending) >= 128 {
		return ""
	}
	token := uuid.NewString()
	f.pending[token] = dest
	return token
}

func (f *memoryFolders) take(token string) memoryDestination {
	f.mu.Lock()
	defer f.mu.Unlock()
	dest := f.pending[token]
	delete(f.pending, token)
	return dest
}

func memoryMarkdown(values []string) string {
	// Render literal text, including anything that looks like HTML or an image.
	escape := strings.NewReplacer("\\", "\\\\", "<", "\\<", ">", "\\>", "[", "\\[", "]", "\\]", "*", "\\*", "_", "\\_", "`", "\\`", "&", "\\&")
	var b strings.Builder
	b.WriteString("# About me\n\n")
	for _, value := range values {
		b.WriteString("- " + escape.Replace(value) + "\n")
	}
	return b.String()
}

func (h *Handler) ReviewMemoryFolder(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !workspace.ExactLocalOrigin(r) || h.exports == nil {
		orihttp.Forbidden(w, "Choose a destination from Ori on this computer.")
		return
	}
	user, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	var body struct {
		memoryExportRequest
		Path string `json:"path"`
	}
	if decodeBoundedRequest(w, r, &body) != nil || len(body.Selected) == 0 {
		orihttp.BadRequest(w, "Choose approved facts before choosing a folder.")
		return
	}
	if body.Path == "" {
		path, chosen, err := platform.ChooseFolder(r.Context(), "Choose where to create Ori Memory")
		if err != nil {
			orihttp.ServiceUnavailable(w, "Folder picker unavailable. Paste a folder path instead.")
			return
		}
		if !chosen {
			orihttp.Success(w, map[string]bool{"cancelled": true})
			return
		}
		body.Path = path
	}
	checked, err := h.exports.check(body.Path)
	if err != nil {
		orihttp.BadRequest(w, folderpath.Message(err))
		return
	}
	info, err := os.Stat(checked.Path) // #nosec G304 G703 -- canonical, authorized directory from folderpath.Check
	if err != nil || !info.IsDir() {
		orihttp.BadRequest(w, "Choose an available folder.")
		return
	}
	values, err := h.knowledgeReview.SelectedMemory(r.Context(), user, body.Selected)
	if err != nil {
		writeKnowledgeReviewError(w, err)
		return
	}
	content := memoryMarkdown(values)
	token := h.exports.issue(memoryDestination{user: user, path: checked.Path, dir: info, revisions: body.Selected, digest: sha256.Sum256([]byte(content)), expires: time.Now().Add(5 * time.Minute)})
	if token == "" {
		orihttp.ServiceUnavailable(w, "Too many open previews. Try again in five minutes.")
		return
	}
	orihttp.Success(w, map[string]string{"token": token, "path": filepath.Join(checked.Path, memoryDirectory, memoryFile), "markdown": content, "warning": folderpath.WarningNote(checked.Warning)})
}

func (h *Handler) SaveMemoryFolder(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !workspace.ExactLocalOrigin(r) || h.exports == nil {
		orihttp.Forbidden(w, "Save from Ori on this computer.")
		return
	}
	user, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	var body struct {
		Token string `json:"token"`
	}
	if decodeBoundedRequest(w, r, &body) != nil || body.Token == "" {
		orihttp.BadRequest(w, "Confirm the preview first.")
		return
	}
	dest := h.exports.take(body.Token)
	if dest.user != user || !time.Now().Before(dest.expires) {
		orihttp.Conflict(w, "This preview expired. Review the destination and facts again.")
		return
	}
	checked, err := h.exports.check(dest.path)
	if err != nil || checked.Path != dest.path {
		orihttp.Conflict(w, "The destination changed. Review it again.")
		return
	}
	values, err := h.knowledgeReview.SelectedMemory(r.Context(), user, dest.revisions)
	if err != nil {
		writeKnowledgeReviewError(w, err)
		return
	}
	content := memoryMarkdown(values)
	if sha256.Sum256([]byte(content)) != dest.digest || r.Context().Err() != nil {
		orihttp.Conflict(w, "Review these facts again.")
		return
	}
	if err := dest.write(content); err != nil {
		switch {
		case errors.Is(err, os.ErrExist):
			orihttp.BadRequest(w, "Ori Memory already exists. Nothing was overwritten. Choose another folder.")
		case errors.Is(err, os.ErrPermission):
			orihttp.Forbidden(w, "Write access denied. Check the destination before trying another folder.")
		default:
			orihttp.InternalError(w, "Could not confirm a complete copy. Check the folder before trying again.")
		}
		return
	}
	orihttp.Success(w, map[string]bool{"saved": true})
}

func (d memoryDestination) write(content string) error {
	return d.publish(func(file *os.File) error {
		if _, err := file.WriteString(content); err != nil {
			return err
		}
		return durable.Sync(file)
	})
}

func (d memoryDestination) publish(write func(*os.File) error) (err error) {
	parent, err := os.OpenRoot(d.path) // #nosec G304 G703 -- server-held, rechecked selection, verified below before any writes
	if err != nil {
		return err
	}
	defer func() { _ = parent.Close() }()
	current, err := parent.Stat(".")
	if err != nil || !os.SameFile(current, d.dir) {
		return os.ErrInvalid
	}
	if err := parent.Mkdir(memoryDirectory, 0700); err != nil {
		return err
	}
	info, err := parent.Lstat(memoryDirectory)
	if err != nil || !info.IsDir() {
		return os.ErrInvalid
	}
	defer func() {
		// On failure remove only our own new directory, and only if it
		// is still empty. Never recursively remove user files.
		if err != nil {
			if now, e := parent.Lstat(memoryDirectory); e == nil && os.SameFile(now, info) {
				_ = parent.Remove(memoryDirectory)
			}
		}
	}()
	dir, err := parent.OpenRoot(memoryDirectory)
	if err != nil {
		return err
	}
	defer func() { _ = dir.Close() }()
	current, err = dir.Stat(".")
	if err != nil || !os.SameFile(current, info) {
		return os.ErrInvalid
	}
	// Publish the complete, closed file with a no-replace link. A write
	// failure cannot expose a partial About me.md to a watching application.
	stage := ".ori-" + uuid.NewString() + ".tmp"
	file, err := dir.OpenFile(stage, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	staged, statErr := file.Stat()
	if statErr != nil {
		return errors.Join(statErr, file.Close())
	}
	sameStage := func() bool {
		current, e := dir.Lstat(stage)
		return e == nil && os.SameFile(current, staged)
	}
	defer func() {
		if sameStage() {
			err = errors.Join(err, dir.Remove(stage))
		}
	}()
	writeErr := write(file)
	if e := errors.Join(writeErr, file.Close()); e != nil {
		return e
	}
	if !sameStage() {
		return os.ErrInvalid
	}
	return dir.Link(stage, memoryFile)
}
