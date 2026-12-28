package workspace

import (
	"net/http"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/platform"
)

// linkedFileSources reads portable, owner-scoped references, not the label of
// a group or the workspace's primary project locator. A missing external root
// is still a source: its disclosure should offer retry, not imply emptiness.
func (h *HTTPHandler) linkedFileSources(owner string) ([]DirectoryReference, error) {
	if h.folderResolver == nil || h.folderWorkspaceResolver == nil {
		return nil, ErrSourceUnreadable
	}
	ws, err := h.folderWorkspaceResolver.GetFolderWorkspace(owner)
	if err != nil || ws == nil || ws.ID != owner || ws.Status == StatusTrashed || ws.Status == StatusMissing {
		return nil, ErrSourceMissing
	}
	own, err := h.folderResolver.GetFolderPath(owner)
	if err != nil || !filepath.IsAbs(own) {
		return nil, ErrSourceUnreadable
	}
	var sources []DirectoryReference
	for _, ref := range ws.DirectoryReferences {
		if ref.ID == "" || ref.WorkspaceID != owner || ref.Purpose != "" || !filepath.IsAbs(ref.Path) || isPathWithin(ref.Path, own) {
			continue
		}
		sources = append(sources, ref)
	}
	return sources, nil
}

func (h *HTTPHandler) addLinkedFileSources(owner string, response map[string]any) {
	sources, err := h.linkedFileSources(owner)
	if err != nil {
		response["linked_sources_unavailable"] = true
		return
	}
	type source struct {
		ID   string `json:"id"`
		Name string `json:"name"`
		LinkedFolderView
	}
	ws, err := h.store.Get(owner)
	if err != nil || ws == nil {
		response["linked_sources_unavailable"] = true
		return
	}
	out := make([]source, 0, len(sources))
	for _, ref := range sources {
		out = append(out, source{ID: ref.ID, Name: ref.Name, LinkedFolderView: ws.ViewLinkedFolder(ref, "")})
	}
	response["linked_sources"] = out
}

func (h *HTTPHandler) linkedFileSource(owner, id string) (DirectoryReference, error) {
	sources, err := h.linkedFileSources(owner)
	if err != nil {
		return DirectoryReference{}, err
	}
	for _, source := range sources {
		if source.ID == id {
			return source, nil
		}
	}
	return DirectoryReference{}, ErrSourceMissing
}

// A collection may point beyond Files' first page. Verify exactly one
// top-level entry against this listing's root. The supplemental row grants
// no move, open or preview action and never enumerates children.
func includeLinkedOriginal(source DirectoryReference, listing *DirectoryListing, encoded, stamp string) {
	if encoded == "" || len(encoded) > 1024 || stamp == "" {
		return
	}
	name, err := url.PathUnescape(encoded)
	if err != nil || strings.ContainsAny(name, "/\\") || slices.ContainsFunc(listing.Entries, func(e DirectoryEntry) bool { return e.Name == name }) {
		return
	}
	chain, err := WitnessedFolderChain(source.Path, name, listing.rootIdentity)
	if err != nil || len(chain) != 1 || directoryid.ListingStamp(source.WorkspaceID, source.ID, name, listing.rootIdentity, chain[0].Identity) != stamp {
		return
	}
	listing.Entries = append(listing.Entries, DirectoryEntry{Name: name, RelativePath: name, Kind: "folder", Version: chain[0], folderVerified: true})
}

// ListLinkedFilePage lists only the disclosed directory. Neither this action
// nor the source summary registers attachments, reads documents or opens apps.
func (h *HTTPHandler) ListLinkedFilePage(w http.ResponseWriter, r *http.Request) {
	h.listLinkedPage(w, r, false)
}

// A collection can point past the bounded Files page. Recheck just the
// selected name through held directories. Never enumerate siblings or give
// this read-only view a selection for moving or trashing an original.
func (h *HTTPHandler) listLinkedDocument(w http.ResponseWriter, r *http.Request, source DirectoryReference) {
	unavailable := func() { orihttp.NotFound(w, "Original unavailable") }
	if !h.linkedDesktop || h.openFile == nil || !linkedOpenLocal(r) {
		unavailable()
		return
	}
	name, err := url.PathUnescape(r.Header.Get("X-Ori-File-Name"))
	if err != nil || name == "" || strings.ContainsAny(name, "/\\") {
		unavailable()
		return
	}
	rel := name
	if dir := r.URL.Query().Get("path"); dir != "" {
		rel = dir + "/" + name
	}
	if clean, err := ContainedRelativePath(rel); err != nil || clean != rel {
		unavailable()
		return
	}
	root, id, err := openLinkedRoot(source.Path)
	if err != nil {
		unavailable()
		return
	}
	defer func() { _ = root.Close() }()
	parent, base, release, err := containedParent(root, rel)
	if err != nil {
		unavailable()
		return
	}
	defer release()
	info, err := parent.Lstat(base)
	if err != nil || !info.Mode().IsRegular() {
		unavailable()
		return
	}
	v := sourceVersion(info)
	stamp := directoryid.FileListingStamp(source.WorkspaceID, source.ID, rel, v.Identity, v.Modified, v.Changed)
	if stamp == "" || stamp != r.Header.Get("X-Ori-File-Stamp") {
		unavailable()
		return
	}
	entry := DirectoryEntry{Name: name, RelativePath: rel, Kind: "file", Version: v, mode: info.Mode(), ModTime: info.ModTime(), Size: info.Size()}
	actions := h.linkedActions(source, id, entry, time.Now().Add(linkedSelectionTTL).Unix())
	row := struct {
		DirectoryEntry
		linkedActions
		FileStamp string `json:"file_stamp"`
	}{entry, linkedActions{Selection: actions.Selection, OpenLabel: actions.OpenLabel, PreviewSelection: actions.PreviewSelection}, stamp}
	writeJSON(w, http.StatusOK, map[string]any{"entries": []any{row}, "partial": true, "desktop_disabled": platform.DesktopOpenDisabled()})
}

// CanSuggestDownloads is Files' half of the linked report's eligibility. The
// look independently verifies the physical folder and its Downloads policy.
func (h *HTTPHandler) CanSuggestDownloads(workspaceID, link string) bool {
	if h == nil || !h.linkedDesktop || h.openFile == nil || h.linkedMoves == nil || len(h.linkedSelectionKey) == 0 {
		return false
	}
	ref, err := h.linkedFileSource(workspaceID, link)
	return err == nil && downloadsLink(ref) && h.validMutationFolder(ref.Path)
}

// ListAskingDownloads reads the same immediate children and signs the same
// selections as Files. A report read is never a suggestion request.
func (h *HTTPHandler) ListAskingDownloads(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !localProposalRead(r) || !linkedOpenLocal(r) || r.URL.RawQuery != "" || !h.linkedDesktop || h.openFile == nil || h.linkedMoves == nil || len(h.linkedSelectionKey) == 0 {
		orihttp.Forbidden(w, "Use Files on the local Mac for this action")
		return
	}
	h.listLinkedPage(w, r, true)
}

func (h *HTTPHandler) listLinkedPage(w http.ResponseWriter, r *http.Request, asking bool) {
	w.Header().Set("Cache-Control", "no-store")
	source, err := h.linkedFileSource(r.PathValue("workspaceID"), r.PathValue("dirId"))
	if err != nil {
		orihttp.NotFound(w, "Linked folder is no longer available")
		return
	}
	if asking {
		// Only allocate a lock for a real source. Hold it from the listing
		// through pruning so a concurrent Move or Undo cannot lose an answer.
		unlock := lockLinkedMoves(source)
		defer unlock()
		fresh, err := h.linkedFileSource(source.WorkspaceID, source.ID)
		if err != nil || fresh != source || !downloadsLink(source) || !h.validMutationFolder(source.Path) || h.ownDownloads == nil || !h.ownDownloads(source.Path) {
			orihttp.Forbidden(w, "This Downloads link is not available for moves.")
			return
		}
	}
	if !asking && (r.Header.Get("X-Ori-File-Stamp") != "" || r.Header.Get("X-Ori-File-Name") != "") {
		h.listLinkedDocument(w, r, source)
		return
	}
	listing, err := listContainedPage(source.Path, r.URL.Query().Get("path"))
	if err != nil {
		orihttp.NotFound(w, "Folder unavailable")
		return
	}
	var arrivals map[string]string
	if asking {
		arrivals = h.downloadHelp.arrivals(source)
		if listing.Truncated {
			h.includeArrivals(source, &listing, arrivals)
		}
	}
	pageLength := len(listing.Entries)
	if !asking && listing.Truncated && r.URL.Query().Get("path") == "" {
		includeLinkedOriginal(source, &listing, r.Header.Get("X-Ori-Folder-Name"), r.Header.Get("X-Ori-Folder-Stamp"))
	}
	type listedEntry struct {
		DirectoryEntry
		linkedActions
		Asks          bool               `json:"asks,omitempty"`
		Arrival       string             `json:"arrival,omitempty"` // in the open notice, under this key
		ChatSelection string             `json:"chat_selection,omitempty"`
		ChatVersion   string             `json:"chat_version,omitempty"`
		Ticket        *downloadTicketRef `json:"ticket,omitempty"`
		FileStamp     string             `json:"file_stamp,omitempty"`
		FolderStamp   string             `json:"folder_stamp,omitempty"`
	}
	var seen map[string]bool
	var reviewed bool
	var record LinkedMoveRecord
	if asking {
		seen, reviewed, record, err = h.linkedMoves.reviewSnapshot(source, listing)
		if err != nil {
			orihttp.ServiceUnavailable(w, "Download review history is unavailable.")
			return
		}
	}
	entries := make([]listedEntry, 0, len(listing.Entries))
	local := h.linkedDesktop && h.openFile != nil && linkedOpenLocal(r)
	expires := time.Now().Add(linkedSelectionTTL).Unix()
	for _, entry := range listing.Entries {
		item := listedEntry{DirectoryEntry: entry}
		if local && entry.Kind == "file" {
			v := entry.Version
			item.FileStamp = directoryid.FileListingStamp(source.WorkspaceID, source.ID, entry.RelativePath, v.Identity, v.Modified, v.Changed)
		}
		// A project folder is stamped from the listing's own no-follow stat: it
		// is never opened, and a song's mark finds it by that identity.
		if entry.folderVerified || entry.Kind == DirectoryEntryProject {
			item.FolderStamp = directoryid.ListingStamp(source.WorkspaceID, source.ID, entry.RelativePath, listing.rootIdentity, entry.Version.Identity)
		}
		if local && len(entries) < pageLength && (entry.Kind == "file" && entry.mode.IsRegular() || entry.Kind == "folder" && entry.folderVerified) {
			item.linkedActions = h.linkedActions(source, listing.rootIdentity, entry, expires)
			item.Asks = asking && item.awaitsReview(entry, seen)
			if item.Asks {
				item.Arrival = arrivals[entry.downloadID]
			}
			if asking && item.Selection != "" {
				// Inbox Open only dispatches to a fixed reader, never the project
				// marker's default app, even if Files offers that separately.
				reader := platform.ReviewDocumentViewer(entry.RelativePath)
				switch {
				case linkedTextFile(entry.RelativePath):
					reader = "TextEdit"
				case linkedRaster(entry.RelativePath) != "":
					reader = "Preview"
				}
				if item.useDefaultApp || reader == "" || platform.DesktopOpenDisabled() {
					item.Selection, item.OpenLabel = "", ""
				} else {
					item.OpenLabel = "Open in " + reader
				}
			}
			if item.Asks && entry.downloadID != "" {
				item.ChatSelection = h.signLinked(source, listing.rootIdentity, entry.RelativePath, "inbox-chat-file", entry.Version, expires)
				// Equality only: a distinct purpose and zero expiry make this
				// useless as a capability, even after the selection expires.
				item.ChatVersion = h.inboxChatVersion(source, listing.rootIdentity, entry)
			}
			if item.Asks && entry.downloadID != "" && h.downloadOwner != nil {
				item.Ticket = h.downloadTicketReference(source, listing.rootIdentity, entry.downloadID, expires)
			}
		}
		entries = append(entries, item)
	}
	result := map[string]any{"entries": entries, "partial": listing.Truncated || listing.Incomplete, "desktop_disabled": platform.DesktopOpenDisabled()}
	if asking {
		result["source_name"] = linkLabel(source)
		result["read_only"] = !desktopWriteAccess(source.Path)
		result["reviewed"] = reviewed
		result["last_review"] = h.downloadResult(source, record)
	}
	if local && r.URL.Query().Get("path") == "" && listing.rootIdentity != "" && h.typedFolderPaths != nil {
		result["destination_selection"] = h.destinationSelection(source, listing.rootIdentity, "", listing.rootIdentity, expires)
	}
	writeJSON(w, http.StatusOK, result)
}
