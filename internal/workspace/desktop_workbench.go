package workspace

import (
	"net/http"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// SetDesktopCheck installs the folder manager's live known-folder policy.
func (h *HTTPHandler) SetDesktopCheck(check func(string) bool) { h.ownDesktop = check }

type desktopView struct {
	Status      string `json:"status"`
	Suggestions int    `json:"suggestions"`
}

// Reopen the Files source on every read and approval. A presentation flag,
// folder name, saved report or a client-supplied path is never authority.
func (h *HTTPHandler) desktopSource(owner, id string) (DirectoryReference, string, error) {
	ref, err := h.linkedFileSource(owner, id)
	if err != nil || h.ownDesktop == nil || !h.ownDesktop(ref.Path) {
		return DirectoryReference{}, "", ErrSourceMissing
	}
	root, witness, err := openLinkedRoot(ref.Path)
	if err != nil {
		return DirectoryReference{}, "", err
	}
	defer func() { _ = root.Close() }()
	if witness == "" || !h.ownDesktop(ref.Path) {
		return DirectoryReference{}, "", ErrSourceChanged
	}
	return ref, witness, nil
}

func (h *HTTPHandler) DesktopWorkbench(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !localProposalRead(r) || r.URL.RawQuery != "" {
		writeMoveRefusal(w, refuse(http.StatusForbidden, "Check Desktop on this computer."))
		return
	}
	ref, witness, err := h.desktopSource(r.PathValue("workspaceID"), r.PathValue("dirId"))
	if err != nil {
		writeMoveRefusal(w, refuse(http.StatusConflict, "Desktop is unavailable. Check its link in Files."))
		return
	}
	listing, err := ListWitnessedPage(ref.Path, "", witness, witness)
	if err != nil {
		writeMoveRefusal(w, refuse(http.StatusConflict, "Could not read Desktop. Check folder permissions."))
		return
	}
	view := desktopView{Status: "Clear"}
	cutoff := time.Now().Add(-7 * 24 * time.Hour)
	for _, entry := range listing.Entries {
		if entry.Kind != "file" || !entry.mode.IsRegular() {
			continue
		}
		if entry.Version.Placeholder {
			listing.Incomplete = true
			continue
		}
		if desktopFileGroup(entry, cutoff) != "" {
			view.Suggestions++
		} else if !entry.ModTime.Before(cutoff) {
			view.Status = "In use"
		}
	}
	if view.Suggestions > 0 {
		view.Status = "Needs attention"
	}
	if listing.Truncated || listing.Incomplete {
		view.Status = "Check incomplete"
	}
	writeJSON(w, http.StatusOK, view)
}

// Require a timestamp-shaped capture name, not just an image extension, the
// word "screenshot" or an old modification date. Never inspect image content.
var desktopCapture = regexp.MustCompile(`(?i)^(screenshot|screen shot)[ _-]\d{4}[-_]\d{2}[-_]\d{2}( at |[ _-])\d{1,2}[.:_-]\d{2}[.:_-]\d{2}([ \x{202F}]?[ap]m)?( \(\d+\))?\.(png|jpe?g|heic)$`)

func desktopFileGroup(entry DirectoryEntry, cutoff time.Time) string {
	if desktopCapture.MatchString(entry.Name) {
		if entry.ModTime.Before(cutoff) {
			return "Screenshots"
		}
		return ""
	}
	name := strings.ToLower(entry.Name)
	if strings.HasPrefix(name, "export-") || strings.HasPrefix(name, "export ") || strings.HasPrefix(name, "export_") {
		return "Temporary exports"
	}
	switch filepath.Ext(name) {
	case ".pdf", ".doc", ".docx", ".xlsx", ".pptx", ".pages", ".numbers", ".txt", ".rtf", ".csv":
		return "Loose documents"
	}
	return ""
}
