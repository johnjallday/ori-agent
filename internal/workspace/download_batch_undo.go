package workspace

import (
	"errors"
	"os"
	"path/filepath"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

func openInboxTrash(create bool) (*os.Root, string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, "", err
	}
	path := filepath.Join(home, ".Trash")
	if create {
		if err := os.Mkdir(path, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return nil, "", err
		}
	}
	return openLinkedRoot(path)
}

// Work backwards: the first item filed in a new folder owns its cleanup.
// Claim each rename durably. A second press returns the same outcomes, never
// a fresh attempt on a file someone might have placed there in the meantime.
func (h *HTTPHandler) undoInbox(ref DirectoryReference, root *os.Root, id string, b inboxBatch, current func() bool) (inboxReceipt, error) {
	save := func() error { return h.linkedMoves.saveInbox(ref, id, b) }
	for i := len(b.Entries) - 1; i >= 0; i-- {
		e := &b.Entries[i]
		if e.Undo != "" || (!e.applied() && !e.Created) {
			continue
		}
		if e.Result == "kept" {
			e.Undo = "back"
		} else {
			e.Undo = "Undo interrupted. Check both folders."
			if err := save(); err != nil {
				return inboxReceipt{}, err
			}
			// The durable claim can take time. Leave this item eligible for a
			// manual retry when the original hire no longer owns the review.
			if !current() {
				e.Undo, e.Message = "", managerChanged
				if err := save(); err != nil {
					return inboxReceipt{}, err
				}
				break
			}
			e.Undo = h.restoreInboxEntry(ref, root, id, e)
			if e.Undo == "back" {
				h.downloadHelp.putBack(ref.Path, root, e.Name)
			}
		}
		if err := save(); err != nil {
			return inboxReceipt{}, err
		}
	}
	return b.receipt(), nil
}

func (h *HTTPHandler) restoreInboxEntry(ref DirectoryReference, root *os.Root, id string, e *inboxEntry) string {
	const changed = "Destination changed, disconnected or unavailable."
	fresh, err := h.linkedFileSource(ref.WorkspaceID, ref.ID)
	if err != nil || fresh != ref || !h.validMutationFolder(ref.Path) || !linkedParentStillHere(ref.Path, id, e.Name, root) {
		return "Downloads changed or is unavailable."
	}
	if e.Action == "trash" {
		trash, trashID, err := openInboxTrash(false)
		if err != nil {
			return "Trash unavailable. Check permissions."
		}
		defer func() { _ = trash.Close() }()
		if trashID != e.RootID {
			return "Trash changed. Check the original in Trash."
		}
		return restoreInboxFile(trash, root, e)
	}
	if e.Into == nil {
		return changed
	}
	place, err := h.choosePlace(ref, id, e.Into.LinkID)
	if err != nil {
		return changed
	}
	d := ref
	if place != nil {
		d = place.ref
	}
	record := LinkedMoveRecord{WorkspaceID: ref.WorkspaceID, Into: e.Into}
	if !record.matchesInto(d) || !h.validMutationFolder(filepath.Join(d.Path, e.Folder)) {
		return changed
	}
	top, rootID, err := openLinkedRoot(d.Path)
	if err != nil {
		return changed
	}
	defer func() { _ = top.Close() }()
	if rootID != e.RootID || !sameDisk(id, rootID) {
		return changed
	}
	from, release, err := openLinkedFolder(top, e.Folder)
	if err != nil {
		return changed
	}
	defer release()
	if info, err := from.Stat("."); err != nil || directoryid.Witness(info) != e.Witness || !linkedParentStillHere(d.Path, rootID, filepath.Join(e.Folder, e.Leaf), from) {
		return changed
	}
	result := "back"
	if e.applied() {
		result = restoreInboxFile(from, root, e)
	}
	if e.Created && result == "back" && removeEmptyFolder(top, e.Folder, e.Witness) != nil {
		// The file is back even when later arrivals keep the folder alive.
		e.Message = "New folder remains (changed or not empty)."
	}
	return result
}

func restoreInboxFile(from, to *os.Root, e *inboxEntry) string {
	info, err := from.Lstat(e.Leaf)
	if err != nil || downloadIdentity(info) != e.Identity || sourceVersion(info) != e.Version {
		return "File changed or missing. Nothing substituted."
	}
	if err := moveLinkedAs(from, e.Leaf, to, e.Name, e.Version, false); err != nil {
		return moveFailure(err)
	}
	return "back"
}
