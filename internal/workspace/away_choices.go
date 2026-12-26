package workspace

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

type AwayDeskChoice struct {
	Title, Reason    string
	Pinned, CanGroup bool
}

// AwayDesktop snapshots the journal once per report, without listing any
// children or issuing action tokens. Each lookup checks the live item. An
// unavailable journal or protected screenshot never opts into grouping.
func (h *HTTPHandler) AwayDesktop(ctx context.Context, owner, id, link, path string) func(string) AwayDeskChoice {
	none := func(string) AwayDeskChoice { return AwayDeskChoice{} }
	if h == nil || h.linkedMoves == nil || h.desktopOwner(ctx, id) != owner {
		return none
	}
	ref, witness, err := h.desktopSource(id, link)
	if err != nil || ref.Path != path {
		return none
	}
	doc, err := h.linkedMoves.desktopJournal()
	if err != nil {
		return none
	}
	view := desktopView{owner: owner}
	groups := h.loadBoard(ctx, &view, doc, ref, witness)
	pref := h.deskPreference(id, view.scope)
	return func(name string) AwayDeskChoice {
		if filepath.Base(name) != name || ctx.Err() != nil {
			return AwayDeskChoice{}
		}
		root, current, err := openLinkedRoot(path)
		if err != nil {
			return AwayDeskChoice{}
		}
		defer func() { _ = root.Close() }()
		info, err := root.Lstat(name)
		if err != nil || !info.Mode().IsRegular() || current != witness {
			return AwayDeskChoice{}
		}
		key := desktopKeepKey(root, info)
		if key == "" {
			return AwayDeskChoice{}
		}
		if doc.DesktopKeeps[key] || doc.DesktopKeeps[deskHash(owner, key)] {
			return AwayDeskChoice{Title: "Keep visible", Reason: "You pinned this item in Workbench.", Pinned: true}
		}
		if group, ok := groups[key]; ok {
			if !group.Finished {
				return AwayDeskChoice{Title: "Keep visible", Reason: "Part of active work in Workbench."}
			}
			return AwayDeskChoice{Title: "Finished work", Reason: "You marked this group finished in Workbench."}
		}
		if folderdigest.IsScreenshotName(name) {
			if pref.Unavailable || !info.ModTime().Before(time.Now().Add(-time.Duration(pref.Days)*24*time.Hour)) {
				return AwayDeskChoice{}
			}
			return AwayDeskChoice{Title: "Review temporary clutter", Reason: fmt.Sprintf("Timestamped screenshot unchanged for more than %d days (Workbench threshold).", pref.Days)}
		}
		if desktopFileGroup(DirectoryEntry{Name: name}, time.Time{}) == "Temporary exports" || strings.HasSuffix(strings.ToLower(strings.TrimSuffix(name, filepath.Ext(name))), " export") {
			return AwayDeskChoice{Title: "Review temporary clutter", Reason: "The filename looks like an export. Check whether it is still in use."}
		}
		return AwayDeskChoice{CanGroup: true}
	}
}

// AwayDownload only suggests an existing folder on this exact link, based on
// a confirmed, not forgotten move. An example never grants a new root.
func (h *HTTPHandler) AwayDownload(id, link, path, name string, allowed func(string) bool) (destination, reason, example string, learning bool) {
	if h == nil || h.linkedMoves == nil || h.ownDownloads == nil || !h.ownDownloads(path) {
		return "", "", "", false
	}
	ref, err := h.linkedFileSource(id, link)
	if err != nil || ref.Path != path {
		return "", "", "", false
	}
	root, witness, err := openLinkedRoot(path)
	if err != nil {
		return "", "", "", false
	}
	defer func() { _ = root.Close() }()
	learned, err := h.linkedMoves.learned(ref, witness)
	if err != nil || learned.Off {
		return "", "", "", false
	}
	if name == "" || filepath.Base(name) != name || !learnableName(name) || !h.validMutationFolder(path) || !desktopWriteAccess(path) {
		return "", "", "", true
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
		example = filepath.Join(e.Folder, e.Name)
		if !allowed(example) || !h.currentInboxMove(ref, root, witness, e) {
			break
		}
		return "Downloads / " + e.Folder, fmt.Sprintf("Recurring download: same name pattern and file type as “%s”, which you filed here. See Learned in Downloads to forget that move.", e.Name), example, true
	}
	return "", "", "", true
}

// A remembered label alone cannot prove a destination. Only use a still
// available Mailroom receipt with the folder and post-move file witnesses.
func (h *HTTPHandler) currentInboxMove(ref DirectoryReference, root *os.Root, witness string, e folderExample) bool {
	if filepath.Base(e.Name) != e.Name || e.Move == "" {
		return false
	}
	history, err := h.linkedMoves.inboxHistory(ref, witness)
	if err != nil {
		return false
	}
	for _, batch := range history {
		if batch.ID != e.Move {
			continue
		}
		for _, entry := range batch.Entries {
			if entry.Name != e.Name || entry.Folder != e.Folder || entry.Result != "moved" || entry.Undo != "" || !entry.Into.is(ref, witness) {
				continue
			}
			folder, release, err := openLinkedFolder(root, e.Folder)
			if err != nil {
				return false
			}
			defer release()
			info, err := folder.Stat(".")
			if err != nil || directoryid.Witness(info) != entry.Witness || !desktopWriteAccess(filepath.Join(ref.Path, e.Folder)) {
				return false
			}
			file, err := folder.Lstat(e.Name)
			return err == nil && file.Mode().IsRegular() && sourceVersion(file) == entry.Version
		}
	}
	return false
}
