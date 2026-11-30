package workspace

import (
	"crypto/rand"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

// Short-lived, one-use consent, separate from a reusable folder-picker receipt.
// Keep only a digest, not a list of filenames or an open directory descriptor.
type folderCopyReview struct {
	Workspace, Source, Destination string
	Digest                         [32]byte
	Parent                         os.FileInfo
	Expires                        time.Time
}
type folderCopyReviews struct {
	mu      sync.Mutex
	byToken map[string]folderCopyReview
}

func (s *folderCopyReviews) put(review folderCopyReview) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.byToken == nil {
		s.byToken = make(map[string]folderCopyReview)
	}
	for k, r := range s.byToken {
		if !time.Now().Before(r.Expires) {
			delete(s.byToken, k)
		}
	}
	if len(s.byToken) >= 128 {
		return ""
	}
	token := rand.Text()
	s.byToken[token] = review
	return token
}
func (s *folderCopyReviews) take(token, id string) (folderCopyReview, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, ok := s.byToken[token]
	if !ok || r.Workspace != id {
		return folderCopyReview{}, false
	}
	delete(s.byToken, token)
	return r, time.Now().Before(r.Expires)
}

func (h *HTTPHandler) folderCopyAllowed(w http.ResponseWriter, r *http.Request) bool {
	w.Header().Set("Cache-Control", "no-store")
	if !ExactLocalOrigin(r) || h.typedFolderPaths == nil || h.typedFolderPaths.Allow(r) != nil {
		orihttp.Forbidden(w, "Copy is only available from Ori’s local page")
		return false
	}
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		orihttp.BadRequest(w, "Safe folder copy is unavailable on this platform")
		return false
	}
	return true
}
func writeCopyError(w http.ResponseWriter, err error) {
	if errors.Is(err, errCopyConflict) || errors.Is(err, errCopyChanged) {
		orihttp.Conflict(w, err.Error())
		return
	}
	orihttp.BadRequest(w, err.Error())
}

// SetCreatorCopySource resolves a volatile choice through the creation flow that
// owns it. A display name, chat attachment or linked directory is not a receipt.
func (h *HTTPHandler) SetCreatorCopySource(resolve func(*http.Request, string, string, string) (string, error)) {
	h.creatorCopySource = resolve
}

func (h *HTTPHandler) previewFolderCopy(w http.ResponseWriter, r *http.Request) {
	if !h.folderCopyAllowed(w, r) {
		return
	}
	var req struct {
		Selection        string `json:"selection_token"`
		Setup            string `json:"setup_selection"`
		CreatorSource    string `json:"creator_source"`
		CreatorSelection string `json:"creator_selection"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	id := r.PathValue("workspaceID")
	resolver, ok := h.pathSelectionIssuer.(interface {
		scopedPathSelectionResolver
		Resolve(string) (string, error)
	})
	if !ok {
		orihttp.ServiceUnavailable(w, "Trusted folder selection unavailable")
		return
	}
	var src string
	var err error
	switch {
	case req.CreatorSelection != "" && req.Selection == "" && req.Setup == "" && h.creatorCopySource != nil:
		src, err = h.creatorCopySource(r, id, req.CreatorSource, req.CreatorSelection)
	case req.Selection != "" && req.Setup == "" && req.CreatorSelection == "":
		src, err = resolver.ResolveFor(req.Selection, id)
	case req.Setup != "" && req.Selection == "" && req.CreatorSelection == "":
		src, err = resolver.Resolve(req.Setup)
	default:
		orihttp.BadRequest(w, "Choose one folder before previewing")
		return
	}
	if err != nil || src == "" {
		orihttp.BadRequest(w, "Folder selection expired. Choose the folder again.")
		return
	}
	checked, err := h.typedFolderPaths.Check(src)
	if err != nil {
		writeCopyError(w, err)
		return
	}
	if !sameWorkspaceRoot(src, checked.Path) {
		writeCopyError(w, errCopyChanged)
		return
	}
	dest, err := h.copyDestination(id, src)
	if err != nil {
		writeCopyError(w, err)
		return
	}
	defer func() { _ = dest.Close() }()
	info, err := dest.Stat(".")
	if err != nil {
		writeCopyError(w, err)
		return
	}
	m, digest, err := inspectCopy(r.Context(), src)
	if err != nil {
		writeCopyError(w, err)
		return
	}
	path := filepath.Join(dest.Name(), filepath.Base(src))
	token := h.folderCopyReviews.put(folderCopyReview{id, src, path, digest, info, time.Now().Add(5 * time.Minute)})
	if token == "" {
		orihttp.ServiceUnavailable(w, "Too many pending previews. Try again in five minutes.")
		return
	}
	// Folder-search and agent cards disclose only their reviewed folder label.
	sourceLabel := src
	if req.CreatorSelection != "" {
		sourceLabel = filepath.Base(src)
	}
	writeJSON(w, http.StatusOK, map[string]any{"source": sourceLabel, "destination": path, "files": m.Files, "bytes": m.Bytes, "review_token": token})
}
func (h *HTTPHandler) confirmFolderCopy(w http.ResponseWriter, r *http.Request) {
	if !h.folderCopyAllowed(w, r) {
		return
	}
	var req struct {
		Review string `json:"review_token"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	id := r.PathValue("workspaceID")
	review, ok := h.folderCopyReviews.take(req.Review, id)
	if !ok {
		orihttp.Conflict(w, "Copy preview expired or already used. Preview again.")
		return
	}
	unlock := h.store.Lock(id)
	defer unlock()
	dest, err := h.copyDestination(id, review.Source)
	if err != nil {
		writeCopyError(w, err)
		return
	}
	defer func() { _ = dest.Close() }()
	matches := func(root *os.Root) bool {
		current, err := root.Stat(".")
		return err == nil && os.SameFile(current, review.Parent) && filepath.Join(root.Name(), filepath.Base(review.Source)) == review.Destination
	}
	if !matches(dest) {
		writeCopyError(w, errCopyChanged)
		return
	}
	m, digest, err := inspectCopy(r.Context(), review.Source)
	if err != nil {
		writeCopyError(w, err)
		return
	}
	if digest != review.Digest {
		writeCopyError(w, errCopyChanged)
		return
	}
	err = stageCopy(r.Context(), dest, review.Source, m, func() error {
		_, d, err := inspectCopy(r.Context(), review.Source)
		if err != nil {
			return err
		}
		if d != digest {
			return errCopyChanged
		}
		fresh, err := h.copyDestination(id, review.Source)
		if err != nil {
			return err
		}
		defer func() { _ = fresh.Close() }()
		if !matches(fresh) {
			return errCopyChanged
		}
		return nil
	})
	if err != nil {
		writeCopyError(w, err)
		return
	}
	h.publishWorkspaceFolderEvent(id, "folder.created", map[string]any{"path": filepath.Base(review.Source)})
	writeJSON(w, http.StatusCreated, map[string]any{"destination": review.Destination})
}
