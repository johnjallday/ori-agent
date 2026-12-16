package sessionhttp

import (
	"net/http"

	"github.com/johnjallday/ori-agent/internal/filejanitor"
	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// EverydayListing reconstructs the original Quick setup review after the
// listing pin was installed. Guided, hired and linked folders cannot borrow it.
func (h *Handler) EverydayListing(owner, id string) (folderagent.EverydayLook, bool) {
	var no folderagent.EverydayLook
	if h.workspaceStore == nil || owner == "" || h.folderManager == nil {
		return no, false
	}
	ws, err := h.anchorStore().Get(id)
	if err != nil || ws == nil || ws.ID != id || ws.OwnerUserID != owner || ws.SharedData[everydayRootKey] == nil || ws.SharedData[guidedPurposeKey] == documentsPurpose || !h.OrdinaryWorkspace(ws) {
		return no, false
	}
	ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID())
	if err != nil || ref == nil {
		return no, false
	}
	kind, manager := h.anchorManager(ws, ref)
	lead, ok := ws.FindUniqueAgentInstance(manager, "")
	if (kind != "documents" && kind != "desktop") || !ok || manager == "" {
		return no, false
	}
	identity, _ := ws.SharedData[everydayRootKey].(string)
	for _, b := range ws.GetMCPBindings() {
		if kind == "documents" && b.Alias == filejanitor.LegacyBindingAlias && h.managedFilingRoot != nil {
			// Filing narrows the same connection. An edited alias is not a grant.
			root, err := h.managedFilingRoot(owner, id)
			if err != nil || root.Owner != owner || root.WorkspaceID != id || root.Path != ref.Path || root.DirectoryReferenceID != ref.ID || root.BindingID != b.ID || root.Generation == "" {
				continue
			}
		} else if b.Alias != workspace.AnchorFolderMCPAlias {
			continue
		}
		if !guidedListingAllowed(ws, lead.ID, b.ID, ref.Path, b.Alias, folderagent.ListingPinAllowed) {
			continue
		}
		look := folderagent.EverydayLook{Owner: owner, WorkspaceID: id, Agent: manager, Instance: lead.ID, Reference: ref.ID, Root: ref.Path, Identity: identity, Binding: b.ID}
		return look, h.everydayStillOwned(look)
	}
	return no, false
}

func (h *Handler) everydayDocumentsDraft(w http.ResponseWriter, ws *workspace.Workspace) bool {
	if h.folderManager == nil {
		return false
	}
	ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID())
	if err != nil || ref == nil {
		return false
	}
	kind, manager := h.anchorManager(ws, ref)
	if kind != "documents" || manager == "" || ws.SharedData[guidedPurposeKey] == documentsPurpose {
		return false
	}
	identity, ok := h.lookupRoleAgentIdentity(manager)
	if !ok {
		return false
	}
	owner, id := ws.OwnerUserID, ws.ID
	draft := map[string]any{"workspace_id": id, "owner": owner, "manager": identity, "everyday_documents": true}
	if room, _ := h.overviewAnchor(ws, ref); room != "documents" || h.folderSearch == nil {
		draft["library_unavailable"] = true
	}
	if look, ok := h.everydayLook(owner, id); ok && look.Agent == manager {
		draft["look_link"] = look.Review()
	} else {
		r, err := h.folderManager.Record(owner, id)
		if err != nil || r.DocumentsLook == nil || r.AgentName != manager {
			return false
		}
		draft["look_state"], draft["look_ticket"] = r.State, r.TicketID
		if r.State == folderagent.StateFailed && r.TicketID == "" {
			draft["look_failure"] = "The first-look ticket could not be opened. Nothing was scanned."
		}
		if summary, err := h.folderManager.DocumentsFirstLook(owner, id); err == nil {
			draft["first_look"] = summary
			draft["organizing_interview"] = folderagent.DocumentsInterview{}
			draft["station_offer"] = h.folderManager.CanOfferEverydayStation(owner, id)
		}
	}
	orihttp.WriteJSON(w, draft)
	return true
}

// DocumentsShelf runs only after Library's owner and librarian checks. Return
// a shortcut, never the report, its witnesses, or a grant to search folders.
func (h *Handler) DocumentsShelf(owner, id string) *filesearch.FolderShelf {
	if h.folderManager == nil {
		return nil
	}
	view, err := h.folderManager.DocumentsFirstLook(owner, id)
	if err != nil {
		return nil
	}
	shelf := filesearch.FolderShelf{Pending: view.Pending, More: view.More || view.CanAsk, Ungrouped: len(view.Ungrouped)}
	for _, g := range view.Suggestions {
		switch {
		case g.Group == nil || g.Group.Action == "keep":
			shelf.Review = true
		case g.Group.CollectionID != "" && g.Group.Action != "remove_collection":
			shelf.Items = append(shelf.Items, filesearch.FolderShortcut{ID: g.Group.CollectionID, Title: g.Group.Name})
		}
	}
	if len(view.Folders) > 0 || shelf.Review || shelf.More {
		return &shelf
	}
	return nil
}

func (h *Handler) handleDocumentsFirstLook(w http.ResponseWriter, r *http.Request, id string) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if h.workspaceStore == nil || h.folderManager == nil || h.everydayAllowed == nil {
		_ = orihttp.RespondForbidden(w, "Documents is unavailable.")
		return
	}
	ws, err := h.workspaceStore.Get(id)
	if err != nil || ws == nil || ws.ID != id || !h.everydayAllowed(r, ws.OwnerUserID) {
		_ = orihttp.RespondForbidden(w, "Documents is unavailable.")
		return
	}
	var choice struct {
		folderagent.DocumentsChoice
		Approval     string `json:"approval,omitempty"`
		CollectionID string `json:"collection_id,omitempty"`
	}
	if !decodeBuildBody(w, r, &choice) {
		return
	}
	if choice.Action != "collection" && choice.CollectionID != "" || choice.SuggestionID != "" && (choice.Action == "collection" || choice.Action == "review_read" || choice.Action == "read_once") {
		_ = orihttp.RespondBadRequest(w, "Choose one action.")
		return
	}
	if choice.Action == "collection" || choice.Action == "locate_folder" || choice.Action == "review_selected" || choice.CollectionAction() {
		if h.folderSearch == nil || h.DocumentsLibrarian(r.Context(), ws.OwnerUserID, id) == "" {
			_ = orihttp.RespondForbidden(w, "Documents Library is unavailable.")
			return
		}
		if choice.Action == "locate_folder" {
			if choice.Approval != "" || len(choice.Folders) != 0 {
				_ = orihttp.RespondBadRequest(w, "Choose one folder.")
				return
			}
			location, err := h.folderManager.LocateSuggestionFolder(ws.OwnerUserID, id, choice.Revision, choice.SuggestionID, choice.Name)
			if err != nil {
				_ = orihttp.RespondError(w, http.StatusConflict, "Original folder unavailable. Check the collection again.")
				return
			}
			orihttp.WriteJSON(w, location)
			return
		}
		if choice.Action == "collection" {
			if choice.Approval != "" || choice.Name != "" || len(choice.Folders) != 0 || choice.Revision != "" {
				_ = orihttp.RespondBadRequest(w, "Choose one collection.")
				return
			}
			view, err := h.folderManager.CollectionReview(ws.OwnerUserID, id, choice.CollectionID)
			if err != nil {
				_ = orihttp.RespondError(w, http.StatusConflict, "Reopen the Library to check this collection.")
				return
			}
			orihttp.WriteJSON(w, view)
			return
		}
	}
	if choice.Action == "review_read" || choice.Action == "read_once" {
		if len(choice.Folders) != 0 || (choice.Action == "read_once") != (choice.Approval != "") {
			_ = orihttp.RespondBadRequest(w, "Review one document first.")
			return
		}
		result, err := h.folderManager.ReadDocumentOnce(r.Context(), ws.OwnerUserID, id, choice.Revision, choice.Name, choice.Approval)
		if err != nil {
			_ = orihttp.RespondError(w, http.StatusConflict, "Check the original version and read access.")
			return
		}
		orihttp.WriteJSON(w, result)
		return
	}
	if choice.Approval != "" {
		_ = orihttp.RespondBadRequest(w, "Choose one action.")
		return
	}
	summary, err := h.folderManager.ChooseDocuments(r.Context(), ws.OwnerUserID, id, choice.DocumentsChoice)
	if err != nil {
		_ = orihttp.RespondError(w, http.StatusConflict, "Reopen Documents to check the report, folders and manager.")
		return
	}
	orihttp.WriteJSON(w, summary)
}
