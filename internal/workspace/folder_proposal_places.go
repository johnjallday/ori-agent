package workspace

import (
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// Suggest folders… files the selected downloads into one folder the person
// chooses when asking: beside the files, as before, or another folder linked
// to the workspace. Which links can be chosen follows Files' move rules (the
// check Files applies before moving anything in a linked folder), not what the
// workspace's agents may do there: a read-only link can be chosen, because
// Files moves the files, never an agent.

// placeFolderMax is the most folder names of a chosen folder the lead is sent.
const placeFolderMax = 200

// suggestPlace is one folder the list under Suggest folders… offers.
type suggestPlace struct {
	DirID    string `json:"dir_id"`
	Name     string `json:"name"`
	Access   string `json:"access"`
	ReadOnly bool   `json:"read_only,omitempty"` // on disk, distinct from the agent's access
}

// placeRefusal says why place cannot be the chosen folder for files in source
// (whose root identity is sourceRootID), or "" with place's root identity when
// it can. The checks run in the order Choose a folder… reports them: Files'
// move rules in their own words, an overlap with the downloads, then the disk.
// linking words the disk refusal for a folder that was about to be linked.
func (h *HTTPHandler) placeRefusal(source DirectoryReference, sourceRootID string, place DirectoryReference, linking bool) (string, string) {
	name, from := linkLabel(place), linkLabel(source)
	if refusal := h.mutationRefusal(place.Path); refusal != "" {
		return refusal, ""
	}
	if folderContains(source.Path, place.Path) || folderContains(place.Path, source.Path) {
		return "That folder overlaps " + from + ". To file inside " + from + ", choose it in the list.", ""
	}
	root, id, err := openLinkedRoot(place.Path)
	if err != nil {
		return name + " is not available on this Mac now.", ""
	}
	_ = root.Close()
	if !sameDisk(sourceRootID, id) {
		if linking {
			return name + " is on a different disk. Ori only moves files within one disk, so nothing was linked.", ""
		}
		return name + " is on a different disk. Ori only moves files within one disk.", ""
	}
	return "", id
}

// chooseFolderToLink checks a folder picked through Choose a folder… before
// it is linked, for files in the Downloads link sourceID. It returns the link
// of this workspace that already has the folder, if one does (used as it is,
// with the access it has), or a refusal; "" and nil link it read only.
func (h *HTTPHandler) chooseFolderToLink(workspaceID, sourceID, picked, name string) (*DirectoryReference, string) {
	source, err := h.linkedFileSource(workspaceID, sourceID)
	if err != nil || !downloadsLink(source) || !h.validMutationFolder(source.Path) {
		return nil, "This Downloads link is not available for moves. Nothing was linked."
	}
	root, sourceRootID, err := openLinkedRoot(source.Path)
	if err != nil {
		return nil, linkLabel(source) + " is not available on this Mac now. Nothing was linked."
	}
	_ = root.Close()
	candidate := DirectoryReference{WorkspaceID: workspaceID, Name: name, Path: picked}
	if refusal, _ := h.placeRefusal(source, sourceRootID, candidate, true); refusal != "" {
		return nil, refusal
	}
	refs, err := h.linkedFileSources(workspaceID)
	if err != nil {
		return nil, "Linked folders are unavailable now. Nothing was linked."
	}
	return existingFolderLink(refs, picked, name)
}

// Match a chosen folder by disk identity, including on case-insensitive volumes.
func existingFolderLink(refs []DirectoryReference, picked, name string) (*DirectoryReference, string) {
	pickedInfo, err := os.Stat(picked) // #nosec G304 G703 -- the folder dialog's checked selection; compared by identity only
	if err != nil {
		return nil, name + " is not available on this Mac now. Nothing was linked."
	}
	for _, ref := range refs {
		if ref.Purpose != "" {
			continue
		}
		if info, err := os.Stat(ref.Path); err == nil && os.SameFile(info, pickedInfo) { // #nosec G304 G703 -- a linked folder, compared by identity only
			return &ref, ""
		}
	}
	return nil, ""
}

// SuggestPlaces handles GET …/directories/{dirId}/suggest-places: the linked
// folders the list under Suggest folders… offers for files in this Downloads
// link, by name and with the access agents have there. Nothing is read inside
// them.
func (h *HTTPHandler) SuggestPlaces(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !localProposalRead(r) || !h.linkedDesktop || h.typedFolderPaths == nil {
		writeMoveRefusal(w, refuse(http.StatusForbidden, "Use Files on the local Mac for this action."))
		return
	}
	workspaceID := r.PathValue("workspaceID")
	source, err := h.linkedFileSource(workspaceID, r.PathValue("dirId"))
	if err != nil || !downloadsLink(source) || !h.validMutationFolder(source.Path) {
		writeMoveRefusal(w, refuse(http.StatusForbidden, "This Downloads link is not available for moves."))
		return
	}
	places := []suggestPlace{}
	root, sourceRootID, err := openLinkedRoot(source.Path)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"places": places})
		return
	}
	_ = root.Close()
	refs, err := h.linkedFileSources(workspaceID)
	ws, wsErr := h.store.Get(workspaceID)
	if err == nil && wsErr == nil && ws != nil {
		for _, ref := range refs {
			if ref.ID == source.ID {
				continue
			}
			if refusal, _ := h.placeRefusal(source, sourceRootID, ref, false); refusal != "" {
				continue
			}
			places = append(places, suggestPlace{DirID: ref.ID, Name: linkLabel(ref), Access: ws.ViewLinkedFolder(ref, "").Access, ReadOnly: !desktopWriteAccess(ref.Path)})
		}
	}
	slices.SortStableFunc(places, func(a, b suggestPlace) int { return compareNames(a.Name, b.Name) })
	writeJSON(w, http.StatusOK, map[string]any{"places": places})
}

// choosePlace resolves the chosen folder a request names, for files in
// source: another link of the same workspace that passes placeRefusal.
func (h *HTTPHandler) choosePlace(source DirectoryReference, sourceRootID, dirID string) (*proposalPlace, error) {
	if dirID == "" || dirID == source.ID {
		return nil, nil
	}
	ref, err := h.linkedFileSource(source.WorkspaceID, dirID)
	if err != nil {
		return nil, refuse(http.StatusConflict, "That folder is no longer linked. Choose it again.")
	}
	refusal, rootID := h.placeRefusal(source, sourceRootID, ref, false)
	if refusal != "" {
		return nil, refuse(http.StatusConflict, refusal+" Nothing was sent.")
	}
	return &proposalPlace{ref: ref, rootID: rootID}, nil
}

// placeFolders lists the folders of a chosen folder Files could move a file
// into, as the lead is sent them and the pickers offer them: its top level,
// then one level down, each in name order and written relative to the chosen
// folder ("Music", "Music/Demos"), at most placeFolderMax, never deeper.
// Hidden folders and Ori's own are left out by the contained listing.
func (h *HTTPHandler) placeFolders(place DirectoryReference, rootID string, probe int64) ([]DirectoryEntry, error) {
	top, err := ListWitnessedPage(place.Path, "", rootID, rootID)
	if err != nil {
		return nil, err
	}
	first := h.movableFolders(place, rootID, top.Entries, probe)
	if len(first) >= placeFolderMax {
		return first[:placeFolderMax], nil
	}
	var below []DirectoryEntry
	for _, parent := range first {
		page, err := ListWitnessedPage(place.Path, parent.RelativePath, rootID, parent.Version.Identity)
		if err != nil {
			continue // a folder that changed or cannot be read lists nothing below it
		}
		below = append(below, h.movableFolders(place, rootID, page.Entries, probe)...)
	}
	slices.SortStableFunc(below, func(a, b DirectoryEntry) int { return compareNames(a.RelativePath, b.RelativePath) })
	all := append(first, below...)
	if len(all) > placeFolderMax {
		all = all[:placeFolderMax]
	}
	return all, nil
}

// movableFolders keeps the entries that are folders Files lists as move
// destinations, in name order.
func (h *HTTPHandler) movableFolders(place DirectoryReference, rootID string, entries []DirectoryEntry, probe int64) []DirectoryEntry {
	var out []DirectoryEntry
	for _, entry := range entries {
		if !entry.folderVerified || !h.validMutationFolder(filepath.Join(place.Path, filepath.FromSlash(entry.RelativePath))) {
			continue
		}
		if h.linkedActions(place, rootID, entry, probe).DestinationSelection == "" {
			continue
		}
		out = append(out, entry)
	}
	slices.SortStableFunc(out, func(a, b DirectoryEntry) int { return compareNames(a.Name, b.Name) })
	return out
}

// compareNames orders names as Files shows them: by letters, then exactly.
func compareNames(a, b string) int {
	if c := strings.Compare(strings.ToLower(a), strings.ToLower(b)); c != 0 {
		return c
	}
	return strings.Compare(a, b)
}

// placeProbe is the expiry used to ask whether Files would issue a
// destination selection, without keeping one.
func placeProbe(now time.Time) int64 { return now.Add(linkedSelectionTTL).Unix() }
