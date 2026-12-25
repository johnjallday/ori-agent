package workspace

import (
	"context"
	"crypto/sha256"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// SetDesktopCheck installs the folder manager's live known-folder policy.
func (h *HTTPHandler) SetDesktopCheck(check func(string) bool) { h.ownDesktop = check }

type desktopView struct {
	Visit                  string             `json:"visit,omitempty"`
	Preference             desktopPreference  `json:"preference"`
	Shortcuts              []deskShortcutView `json:"shortcuts,omitempty"`
	Revision               string             `json:"revision,omitempty"`
	LastVisit              string             `json:"last_visit,omitempty"`
	Work                   []deskGroupView    `json:"work,omitempty"`
	Insight                DesktopInsight     `json:"insight"`
	History                []deskEvent        `json:"history,omitempty"`
	owner, scope, evidence string
	board                  deskBoard
	ScreenshotRevision     string          `json:"screenshot_revision,omitempty"`
	Status                 string          `json:"status"`
	Suggestions            int             `json:"suggestions"`
	Rows                   []desktopRow    `json:"rows"`
	Writable               bool            `json:"writable"`
	Places                 []desktopPlace  `json:"places,omitempty"`
	Undo                   *LinkedMoveLine `json:"undo,omitempty"`
	Setup                  bool            `json:"setup,omitempty"`
	Targets                []DesktopTarget `json:"targets,omitempty"`
}

type desktopRow struct {
	Capture   bool      `json:"capture,omitempty"`
	WorkID    string    `json:"work_id,omitempty"`
	Modified  time.Time `json:"modified"`
	active    bool
	Name      string         `json:"name"`
	Group     string         `json:"group"`
	Selection string         `json:"selection,omitempty"`
	Preview   string         `json:"preview,omitempty"`
	Kept      bool           `json:"kept,omitempty"`
	Folder    *desktopFolder `json:"folder,omitempty"`
	entry     DirectoryEntry
	keepKey   string
	pinKey    string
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
	view, err := h.desktopSnapshot(r.Context(), ref, witness, time.Now().Add(linkedSelectionTTL).Unix())
	if err != nil {
		writeMoveRefusal(w, refuse(http.StatusConflict, "Could not read Desktop. Check folder permissions."))
		return
	}
	// Workbench selection tokens expire and are reissued on every read.
	// Only a material change to eligible screenshots revives a dismissal.
	digest := sha256.New()
	_, _ = fmt.Fprintln(digest, view.scope)
	for _, row := range view.Rows {
		if row.Group == "Screenshots" && !row.Kept && row.Folder == nil {
			_, _ = fmt.Fprintf(digest, "%q:%v\n", row.Name, row.entry.Version)
		}
	}
	view.ScreenshotRevision = fmt.Sprintf("%x", digest.Sum(nil))
	writeJSON(w, http.StatusOK, view)
}

func (h *HTTPHandler) desktopSnapshot(ctx context.Context, ref DirectoryReference, witness string, expires int64) (desktopView, error) {
	return h.desktopListing(ctx, ref, witness, expires, nil)
}

// Single-folder chat reviews need only top-level files. Keep folder inspection,
// shortcut resolution and destination discovery in the full Workbench.
func (h *HTTPHandler) desktopListing(ctx context.Context, ref DirectoryReference, witness string, expires int64, manager *ManagerAssignment) (desktopView, error) {
	filesOnly := manager != nil
	view := desktopView{Status: "Clear", Rows: []desktopRow{}, owner: h.desktopOwner(ctx, ref.WorkspaceID)}
	if view.owner == "" {
		return view, ErrSourceMissing
	}
	listing, err := ListWitnessedPage(ref.Path, "", witness, witness)
	if err != nil {
		return view, err
	}
	root, id, err := openLinkedRoot(ref.Path)
	if err != nil {
		return view, err
	}
	defer func() { _ = root.Close() }()
	if id != witness {
		return view, ErrSourceChanged
	}
	doc, err := h.linkedMoves.desktopJournal()
	if err != nil {
		return view, err
	}
	groups := h.loadBoard(ctx, &view, doc, ref, witness)
	view.Preference = h.deskPreference(ref.WorkspaceID, view.scope)
	view.Writable = h.desktopWritable(ref)
	if view.Writable && !filesOnly {
		view.Places, view.Undo = h.desktopPlaces(ref, id, view.scope, expires)
	}
	archives := map[string]bool{}
	var protected map[string]bool
	if !filesOnly {
		for _, entry := range listing.Entries {
			if entry.Kind == "folder" && protected == nil {
				protected, err = h.desktopProtected(ref.Path)
				if err != nil {
					return view, err
				}
			}
			ext := strings.ToLower(filepath.Ext(entry.Name))
			if entry.Kind == "file" && (ext == ".zip" || ext == ".rar" || ext == ".7z") {
				archives[strings.TrimSuffix(strings.ToLower(entry.Name), ext)] = true
			}
		}
	}
	remaining := 2000
	cutoff := time.Now().Add(-time.Duration(view.Preference.Days) * 24 * time.Hour)
	for _, entry := range listing.Entries {
		if (filesOnly || entry.Kind != "folder") && (entry.Kind != "file" || !entry.mode.IsRegular()) {
			continue
		}
		if entry.Version.Placeholder || entry.Version.Identity == "" {
			listing.Incomplete = true
			continue
		}
		row := desktopRow{Name: entry.Name, entry: entry, Group: desktopFileGroup(entry, cutoff)}
		if entry.Kind == "folder" {
			row.Group = "Folders"
			row.Folder = inspectDesktopFolder(root, entry, protected[strings.ToLower(entry.Name)], archives, &remaining)
			if row.Folder.Protected || row.Folder.Incomplete {
				listing.Incomplete = listing.Incomplete || row.Folder.Incomplete
				view.Rows = append(view.Rows, row)
				continue
			}
			if row.Folder.Project != "" && !view.Setup && h.desktopProjects != nil && view.Writable {
				view.Setup = true
				view.Targets = h.desktopProjects.DesktopTargets(ref.WorkspaceID)
			}
		}
		info, err := root.Lstat(entry.Name)
		if err != nil || sourceVersion(info) != entry.Version {
			listing.Incomplete = true
			continue
		}
		row.keepKey = desktopKeepKey(root, info)
		row.pinKey = deskHash(view.owner, row.keepKey)
		// Legacy pins were keyed only by physical Desktop/item. Preserve them
		// until explicitly released, but scope every new pin to its owner.
		if doc.DesktopKeeps[row.keepKey] {
			row.pinKey = row.keepKey
		}
		row.Kept = doc.DesktopKeeps[row.pinKey]
		row.Modified = entry.ModTime.UTC()
		row.Capture = entry.Kind == "file" && desktopCapture.MatchString(entry.Name)
		if row.Capture && view.Preference.Unavailable {
			row.Group = ""
		}
		if g, ok := groups[row.keepKey]; ok {
			row.Group, row.WorkID, row.active = "", g.ID, !g.Finished
		}
		if !row.Kept && row.Group == "" && !entry.ModTime.Before(cutoff) {
			view.Status = "In use"
		}
		actions := h.linkedActions(ref, witness, entry, expires)
		if h.linkedDesktop && actions.TrashSelection != "" {
			if row.keepKey != "" && h.linkedMoves != nil {
				proof := []any{view.scope, view.board.Revision, view.Preference, entry.Version, row.Group, row.Kept, row.keepKey, row.Folder, row.WorkID, row.active}
				if manager != nil {
					proof = append(proof, manager)
				}
				row.Selection = h.signLinked(ref, witness, entry.Name, "desktop-review", proof, expires)
			}
			if linkedRaster(row.Name) != "" {
				row.Preview = actions.PreviewSelection
			}
		}
		if !row.Kept && row.Group != "" && (row.Folder == nil || row.Folder.Suggest) {
			view.Suggestions++
		}
		view.Rows = append(view.Rows, row)
	}
	h.projectDesk(&view, ref, witness, expires)
	if !filesOnly {
		h.deskShortcuts(&view, ref)
	}
	if view.Suggestions > 0 {
		view.Status = "Needs attention"
	}
	if listing.Truncated || listing.Incomplete {
		view.Status = "Check incomplete"
	}
	return view, nil
}

// Keep follows the actual item, including folders edited or renamed in place.
// Scope it to the physical Desktop, not the link or a name that can be reused.
func desktopKeepKey(root *os.Root, info os.FileInfo) string {
	parent, err := root.Stat(".")
	if err != nil {
		return ""
	}
	a, b := entryBirthIdentity(parent), entryBirthIdentity(info)
	if a == "" || b == "" {
		return ""
	}
	return a + "/" + b
}

// Require a timestamp-shaped capture name, not just an image extension, the
// word "screenshot" or an old modification date. Never inspect image content.
var desktopCapture = regexp.MustCompile(`(?i)^(screenshot|screen shot)[ _-]\d{4}[-_](0[1-9]|1[0-2])[-_](0[1-9]|[12]\d|3[01])( at |[ _-])([01]?\d|2[0-3])[.:_-][0-5]\d[.:_-][0-5]\d([ \x{202F}]?[ap]m)?( \(\d+\))?\.(png|jpe?g|heic)$`)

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
