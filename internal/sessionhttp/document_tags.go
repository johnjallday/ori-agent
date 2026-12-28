package sessionhttp

import (
	"errors"
	"net/http"
	"time"

	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Resolve each route through its own current Documents authority. In
// particular, neither a guided purpose nor an ordinary link is a grant.
func (h *Handler) tagScope(r *http.Request, owner, id string) (filesearch.TagScope, error) {
	var no filesearch.TagScope
	if owner == "" || h.folderSearchAllowed == nil || !h.folderSearchAllowed(r, owner) || h.documentsWitness == nil || h.folderManager == nil {
		return no, filesearch.ErrLink
	}
	ctx := r.Context()
	ws, err := h.workspaceStore.Get(id)
	if err != nil || ws == nil || ws.OwnerUserID != owner || ws.ID != id {
		return no, filesearch.ErrLink
	}
	allowed := h.guidedLookAllowed
	if ws.IsAnchored() && ws.SharedData[guidedPurposeKey] != documentsPurpose && ws.SharedData[everydayRootKey] != nil {
		allowed = h.everydayAllowed
	}
	if allowed == nil || !allowed(r, owner) {
		return no, filesearch.ErrLink
	}
	manager := h.DocumentsLibrarian(ctx, owner, id)
	if manager == "" {
		return no, filesearch.ErrLink
	}
	reference := ws.AnchorDirectoryReferenceID()
	var binding string
	switch {
	case !ws.IsAnchored():
		link, lead := h.linkedDocumentsLibrary(ws)
		if link == "" || lead != manager {
			return no, filesearch.ErrLink
		}
		reference = link
	case ws.SharedData[guidedPurposeKey] == documentsPurpose:
		look, ok := h.guidedDocumentsLook(ctx, ws)
		if !ok || look.verification != "" || look.agent != manager {
			return no, filesearch.ErrLink
		}
		for _, grant := range ws.GetMCPBindings() {
			if grant.Alias == workspace.AnchorFolderMCPAlias {
				binding = grant.ID
			}
		}
		if binding == "" {
			return no, filesearch.ErrLink
		}
	case ws.SharedData[everydayRootKey] != nil:
		look, ok := h.EverydayListing(owner, id)
		binding = look.Binding
		if !ok || look.Reference != reference || look.Agent != manager {
			return no, filesearch.ErrLink
		}
	default:
		if _, _, _, ok := h.folderManager.HiredInterviewOffer(owner, id, manager); !ok {
			return no, filesearch.ErrLink
		}
	}
	ref, err := ws.GetDirectoryReference(reference)
	lead, ok := ws.FindUniqueAgentInstance(manager, "")
	if err != nil || ref == nil || ref.WorkspaceID != id || ref.Purpose != "" || !ok || lead == nil || lead.ID == "" || !lead.EntryPoint {
		return no, filesearch.ErrLink
	}
	other, err := awayBoundaries(id, manager, lead.ID, h.anchorStore(), h.workspaceStore)
	if err != nil {
		return no, err
	}
	root, err := h.folderSearch.AwayRoot(ctx, owner, "documents", other)
	if err != nil || root.Path != ref.Path || root.Witness == "" || h.documentsWitness(ref.Path, time.Time{}) != root.Witness {
		return no, filesearch.ErrLink
	}
	read := folderagent.DocumentsReadBinding(ws, lead.ID, ref.Path, binding)
	return filesearch.TagScope{ReadBinding: read, Root: root, Reference: reference, Manager: manager, Instance: lead.ID, Workspace: id}, nil
}

func (h *Handler) handleDocumentTags(w http.ResponseWriter, r *http.Request, id string, collections bool) {
	w.Header().Set("Cache-Control", "no-store")
	// Probe only the current seat. Ordinary Files pages must not start a
	// listing, request tag data or turn into an editing surface.
	if !collections && r.Method == http.MethodGet {
		if h.folderSearch != nil && h.workspaceStore != nil && r.URL.RawQuery == "" {
			if ws, err := h.workspaceStore.Get(id); err == nil && ws != nil && ws.ID == id {
				if scope, e := h.tagScope(r, ws.OwnerUserID, id); e == nil {
					orihttp.WriteJSON(w, map[string]string{"reference": scope.Reference, "manager": scope.Manager})
					return
				}
			}
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	if h.folderSearch == nil || h.workspaceStore == nil || r.URL.RawQuery != "" {
		_ = orihttp.RespondForbidden(w, "Document tags are unavailable.")
		return
	}
	ws, err := h.workspaceStore.Get(id)
	if err != nil || ws == nil || ws.ID != id || h.folderSearchAllowed == nil || !h.folderSearchAllowed(r, ws.OwnerUserID) {
		_ = orihttp.RespondForbidden(w, "Open Documents as its local owner.")
		return
	}
	owner := ws.OwnerUserID
	resolve := func() (filesearch.TagScope, error) { return h.tagScope(r, owner, id) }
	var view any
	if collections {
		var q filesearch.CollectionRequest
		if !decodeBodyLimit(w, r, &q, 32<<10) {
			return
		}
		view, err = h.folderSearch.DocumentCollections(r.Context(), owner, resolve, q)
	} else {
		var q filesearch.TagRequest
		// Each original can carry multiple overlapping choices in one review.
		if !decodeBodyLimit(w, r, &q, 8<<20) {
			return
		}
		view, err = h.folderSearch.DocumentTags(r.Context(), owner, resolve, q)
	}
	if errors.Is(err, filesearch.ErrLink) {
		_ = orihttp.RespondForbidden(w, "Check Documents access and its manager.")
		return
	}
	if err != nil {
		_ = orihttp.RespondError(w, http.StatusConflict, "The review or originals may have changed. Reopen tags to check.")
		return
	}
	orihttp.WriteJSON(w, view)
}
