package sessionhttp

import (
	"errors"
	"net/http"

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
		if b.Alias != workspace.AnchorFolderMCPAlias {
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
		if h.folderManager.WaitingTurn(r.Key()) {
			draft["look_waiting"] = true
		}
		if r.State == folderagent.StateFailed && r.TicketID == "" {
			draft["look_failure"] = "The first-look ticket could not be opened. Nothing was scanned."
		}
		if summary, err := h.folderManager.DocumentsFirstLook(owner, id); err == nil {
			draft["first_look"] = summary
			draft["organizing_interview"] = folderagent.DocumentsInterview{}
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
		Selection    *folderagent.DocumentsSelection `json:"selection,omitempty"`
		Manager      *workspace.ManagerAssignment    `json:"manager,omitempty"`
		Approval     string                          `json:"approval,omitempty"`
		CollectionID string                          `json:"collection_id,omitempty"`
	}
	if !decodeBuildBody(w, r, &choice) {
		return
	}
	if choice.Action == "list_inside" {
		if (choice.Name == "") == (len(choice.Folders) == 0) || choice.Selection != nil || choice.Manager != nil || choice.Approval != "" || choice.CollectionID != "" || choice.SuggestionID != "" {
			_ = orihttp.RespondBadRequest(w, "Choose folders to look inside.")
			return
		}
		var inside any
		if choice.Name != "" {
			inside, err = h.folderManager.DocumentsInside(r.Context(), ws.OwnerUserID, id, choice.Revision, choice.Name)
		} else {
			inside, err = h.folderManager.DocumentsInsideBatch(r.Context(), ws.OwnerUserID, id, choice.Revision, choice.Folders)
		}
		if err != nil {
			_ = orihttp.RespondError(w, http.StatusConflict, "Couldn’t check this folder. Reopen the report and try again.")
			return
		}
		orihttp.WriteJSON(w, inside)
		return
	}
	// The old unqualified action cannot represent an exact selection.
	if choice.Action == "review_names" {
		_ = orihttp.RespondBadRequest(w, "Preview the names before sending.")
		return
	}
	if choice.Selection != nil || choice.Action == "preview_review" || choice.Action == "send_review" {
		if choice.Selection == nil || choice.Manager != nil || choice.Name != "" || choice.CollectionID != "" || choice.SuggestionID != "" || len(choice.Folders) > 0 ||
			(choice.Action != "preview_review" && choice.Action != "send_review") || (choice.Action == "send_review") != (choice.Approval != "") {
			_ = orihttp.RespondBadRequest(w, "Choose one review.")
			return
		}
		result, err := h.folderManager.ReviewDocuments(r.Context(), ws.OwnerUserID, id, choice.Revision, *choice.Selection, choice.Approval, func(a folderagent.EverydayLook) folderagent.DocumentsDestination {
			return h.documentsDestination(r, a)
		})
		if errors.Is(err, folderagent.ErrDocumentsReply) {
			_ = orihttp.RespondError(w, http.StatusUnprocessableEntity, "The reply did not contain a valid folder review.")
			return
		}
		if errors.Is(err, folderagent.ErrDocumentsModel) {
			_ = orihttp.RespondError(w, http.StatusBadGateway, "The model did not return a complete review.")
			return
		}
		if err != nil {
			_ = orihttp.RespondError(w, http.StatusConflict, "Check the manager’s model, access and original files. Reopen the report before trying again.")
			return
		}
		if g := result.Guide; g != nil && len(g.Questions) > folderagent.MaxDocumentsQuestions {
			g.Questions = g.Questions[:folderagent.MaxDocumentsQuestions]
		}
		orihttp.WriteJSON(w, result)
		return
	}
	if choice.Manager != nil {
		_, ok := h.ResolveManager(r, id, ws.AnchorDirectoryReferenceID(), *choice.Manager)
		if !ok || choice.Manager.Idea != "library" || (choice.Action != "save_collection" && choice.Action != "undo_collection") {
			_ = orihttp.RespondForbidden(w, "Check the Documents manager and collection.")
			return
		}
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

func (h *Handler) SetDocumentsPlanner(resolve func(string, string) WelcomePlanner) {
	h.documentsPlanner = resolve
}

// Consult both rosters. A removed seat may still be present in workspace.json.
func (h *Handler) documentsDestination(r *http.Request, a folderagent.EverydayLook) folderagent.DocumentsDestination {
	var no folderagent.DocumentsDestination
	if h.store == nil || h.documentsPlanner == nil || !h.everydayAllowed(r, a.Owner) {
		return no
	}
	ws, err := h.workspaceStore.Get(a.WorkspaceID)
	if err != nil || ws == nil || ws.ID != a.WorkspaceID || ws.OwnerUserID != a.Owner || ws.AnchorDirectoryReferenceID() != a.Reference {
		return no
	}
	ref, err := ws.GetDirectoryReference(a.Reference)
	if err != nil || ref == nil || ref.Path != a.Root {
		return no
	}
	db, err := h.store.GetWorkspace(r.Context(), a.WorkspaceID)
	if err != nil || db == nil || workspaceAnchorDirectoryID(db) != a.Reference {
		return no
	}
	manager, ok := h.folderReviewManager(db, ws, ref)
	if !ok || manager.Area != "documents" || manager.Name != a.Agent || manager.Instance != a.Instance || manager.Root != a.Identity {
		return no
	}
	p := h.documentsPlanner(a.WorkspaceID, a.Agent)
	return folderagent.DocumentsDestination{Provider: p.Provider, Model: p.Model, Pin: p.Pin, CodexCLI: p.CodexCLI, Send: p.Send}
}
