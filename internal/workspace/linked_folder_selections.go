package workspace

import (
	"net/http"
	"time"
)

// LinkedFolderSelection is what a listing of a folder's parent would issue for
// that folder: its move selection and its destination selection. Neither is a
// path or an identity; both expire like any listed selection.
type LinkedFolderSelection struct {
	MoveSelection        string `json:"move_selection,omitempty"`
	DestinationSelection string `json:"destination_selection,omitempty"`
}

// LinkedFolderSelections signs named folders of one linked folder exactly as
// its listing signs them, for rows Files draws from somewhere other than a
// listing: a Home's song rows and group rows (home-songs-move C16). Only the
// local Mac's own page gets them, as for a listing. A folder that is missing,
// a link or replaced while it is read gets nothing.
func (h *HTTPHandler) LinkedFolderSelections(r *http.Request, owner, dirID string, rels []string) map[string]LinkedFolderSelection {
	out := map[string]LinkedFolderSelection{}
	if h == nil || len(rels) == 0 || !h.linkedDesktop || h.openFile == nil || h.typedFolderPaths == nil || !linkedOpenLocal(r) {
		return out
	}
	ref, err := h.linkedFileSource(owner, dirID)
	if err != nil {
		return out
	}
	root, rootID, err := openLinkedRoot(ref.Path)
	if err != nil {
		return out
	}
	defer func() { _ = root.Close() }()
	expires := time.Now().Add(linkedSelectionTTL).Unix()
	for _, raw := range rels {
		if _, done := out[raw]; done {
			continue
		}
		rel, err := ContainedRelativePath(raw)
		if err != nil || rel != raw {
			continue
		}
		parent, name, release, err := containedParent(root, rel)
		if err != nil {
			continue
		}
		info, err := parent.Lstat(name)
		if err != nil || !info.IsDir() {
			release()
			continue
		}
		version := sourceVersion(info)
		entry := DirectoryEntry{RelativePath: rel, Version: version, mode: info.Mode()}
		if sub, err := openContainedDir(parent, name); err == nil {
			seen, statErr := sub.Stat(".")
			entry.folderVerified = statErr == nil && sourceVersion(seen) == version
			_ = sub.Close()
		}
		release()
		actions := h.linkedActions(ref, rootID, entry, expires)
		if actions.MoveSelection != "" || actions.DestinationSelection != "" {
			out[raw] = LinkedFolderSelection{MoveSelection: actions.MoveSelection, DestinationSelection: actions.DestinationSelection}
		}
	}
	return out
}
