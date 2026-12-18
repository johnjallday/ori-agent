package workspace

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"time"
)

// AwayDesktop reads only the saved decision for one already reviewed item.
// Do not take a Workbench snapshot: that lists children and issues action tokens.
func (h *HTTPHandler) AwayDesktop(ctx context.Context, owner, id, link, path, name string) (string, string) {
	if h == nil || h.linkedMoves == nil || filepath.Base(name) != name || h.desktopOwner(ctx, id) != owner {
		return "", ""
	}
	ref, witness, err := h.desktopSource(id, link)
	if err != nil || ref.Path != path {
		return "", ""
	}
	root, current, err := openLinkedRoot(path)
	if err != nil {
		return "", ""
	}
	defer func() { _ = root.Close() }()
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || current != witness {
		return "", ""
	}
	key := desktopKeepKey(root, info)
	doc, err := h.linkedMoves.desktopJournal()
	if err != nil || key == "" {
		return "", ""
	}
	if doc.DesktopKeeps[key] || doc.DesktopKeeps[deskHash(owner, key)] {
		return "Keep visible", "You pinned this item in Workbench."
	}
	view := desktopView{owner: owner}
	if group, ok := h.loadBoard(ctx, &view, doc, ref, witness)[key]; ok {
		if !group.Finished {
			return "Keep visible", "Part of active work in Workbench."
		}
		return "Finished work", "You marked this group finished in Workbench."
	}
	if desktopCapture.MatchString(name) {
		pref := h.deskPreference(id, view.scope)
		if pref.Unavailable || !info.ModTime().Before(time.Now().Add(-time.Duration(pref.Days)*24*time.Hour)) {
			return "", ""
		}
		return "Review temporary clutter", fmt.Sprintf("Timestamped screenshot unchanged for more than %d days (Workbench threshold).", pref.Days)
	}
	if desktopFileGroup(DirectoryEntry{Name: name}, time.Time{}) == "Temporary exports" || strings.HasSuffix(strings.ToLower(strings.TrimSuffix(name, filepath.Ext(name))), " export") {
		return "Review temporary clutter", "The filename looks like an export. Check whether it is still in use."
	}
	return "", ""
}

// AwayDownload only suggests an existing folder on this exact link, based on
// a confirmed, not forgotten move. An example never grants a new root.
func (h *HTTPHandler) AwayDownload(id, link, path, name string, allowed func(string) bool) (destination, reason string, learning bool) {
	if h == nil || h.linkedMoves == nil || h.ownDownloads == nil || !h.ownDownloads(path) {
		return "", "", false
	}
	ref, err := h.linkedFileSource(id, link)
	if err != nil || ref.Path != path {
		return "", "", false
	}
	root, witness, err := openLinkedRoot(path)
	if err != nil {
		return "", "", false
	}
	defer func() { _ = root.Close() }()
	learned, err := h.linkedMoves.learned(ref, witness)
	if err != nil || learned.Off {
		return "", "", false
	}
	if name == "" || filepath.Base(name) != name || !learnableName(name) {
		return "", "", true
	}
	kind := exampleKind(name)
	for i := len(learned.Examples) - 1; i >= 0; i-- {
		e := learned.Examples[i]
		if e.Type != fileType(name) || exampleKind(e.Name) != kind || !learnableName(e.Name) {
			continue
		}
		if e.Into == nil || !e.Into.is(ref, witness) || e.Folder == "" || !allowed(e.Folder) {
			break
		}
		_, release, err := openLinkedFolder(root, e.Folder)
		if err != nil {
			break
		}
		release()
		return "Downloads / " + e.Folder, fmt.Sprintf("Recurring download: same name pattern and file type as “%s”, which you filed here. See Learned in Downloads to forget that move.", e.Name), true
	}
	return "", "", true
}
