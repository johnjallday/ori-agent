package sessionhttp

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	orihttp "github.com/johnjallday/ori-agent/internal/http"

	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/session"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// SetFolderSearch enables the optional filename effect for ordinary, reviewed
// anchored creation. The local Files boundary is narrower than workspace API
// access and is rechecked on both review and confirmation.
func (h *Handler) SetFolderSearch(s *filesearch.Service, allowed func(*http.Request, string) bool) {
	h.folderSearch, h.folderSearchAllowed = s, allowed
}

func (h *Handler) resolveSearchableAnchor(r *http.Request, owner string, req createWorkspaceRequest) (string, error) {
	if h.folderSearch == nil || h.folderSearchAllowed == nil || !h.folderSearchAllowed(r, owner) {
		return "", filesearch.ErrUnavailable
	}
	if req.FolderSelection == "" || req.AnchorPath != "" || req.BuildSessionID != "" || req.Kind == "group" || req.ProjectConnection != nil || req.Location != "" {
		return "", errors.New("choose one folder with the folder controls before review")
	}
	if err := h.folderSearch.CanCreate(r.Context(), owner, req.FolderSelection); err != nil {
		return "", err
	}
	return h.folderSearch.ReviewedRoot(r.Context(), owner, req.FolderSelection)
}

func (h *Handler) SetDesktopReturn(read func(context.Context, string, string) string) {
	h.desktopReturn = read
}

func (h *Handler) SetEverydayLookCheck(allowed func(*http.Request, string) bool) {
	h.everydayAllowed = allowed
}

// Only a reviewed, still-linked folder supplies manager defaults. A missing
// suggestion leaves ordinary workspace staffing available; no model is called.
func (h *Handler) handleFolderManagerDraft(w http.ResponseWriter, r *http.Request, id string) {
	if r.Method != http.MethodGet {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if h.workspaceStore != nil {
		ws, err := h.workspaceStore.Get(id)
		if err == nil && ws != nil && ws.ID == id && ws.SharedData[guidedPurposeKey] == documentsPurpose && h.guidedLookDraft(w, r, ws) {
			return
		}
		// An existing folder hire keeps its ordinary report and decisions. Offer
		// only the interview, not guided creation, a scan or a new grant.
		if err == nil && ws != nil && ws.ID == id && ws.SharedData[guidedPurposeKey] != documentsPurpose && h.folderManager != nil && h.guidedLookAllowed != nil && h.guidedLookAllowed(r, ws.OwnerUserID) {
			if link, manager := h.linkedDocumentsLibrary(ws); link != "" {
				orihttp.WriteJSON(w, map[string]any{
					"workspace_id": id, "owner": ws.OwnerUserID, "manager": map[string]string{"name": manager},
					"documents_link": link,
				})
				return
			}
			lead := ws.EntryAgentName()
			if question, state, ticket, ok := h.folderManager.HiredInterviewOffer(ws.OwnerUserID, id, lead); ok {
				orihttp.WriteJSON(w, map[string]any{
					"workspace_id": id, "owner": ws.OwnerUserID, "manager": map[string]string{"name": lead},
					"look_state": state, "look_ticket": ticket, "existing_report": true, "organizing_interview": question,
				})
				return
			}
		}
		if err == nil && ws != nil && ws.ID == id && ws.SharedData[everydayRootKey] != nil && h.everydayAllowed != nil && h.everydayAllowed(r, ws.OwnerUserID) {
			if h.everydayDocumentsDraft(w, ws) {
				return
			}
			if ref, e := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID()); e == nil && ref != nil && h.folderManager.IsDesktop(ref.Path) {
				draft := map[string]string{"workspace_id": id, "name": ws.EntryAgentName(), "desktop_link": ref.ID}
				if look, ok := h.everydayLook(ws.OwnerUserID, id); ok && h.everydayStillOwned(look) {
					draft["look_link"] = look.Review()
				} else if rec, err := h.folderManager.Record(ws.OwnerUserID, id); err == nil && rec.DesktopLook != nil && rec.AgentName == ws.EntryAgentName() {
					draft["look_state"] = string(rec.State)
					draft["look_failure"] = rec.Failure
					if h.folderManager.WaitingTurn(rec.Key()) {
						draft["look_waiting"] = "true"
					}
					if live, ok := h.EverydayListing(ws.OwnerUserID, id); ok && rec.DesktopLook.Binding == live.Review() {
						draft["observation"] = rec.DesktopLook.Observation
						if h.desktopReturn != nil {
							if line := h.desktopReturn(r.Context(), id, ref.ID); line != "" {
								draft["observation"] = line
							}
						}
					}
				}
				orihttp.WriteJSON(w, draft)
				return
			}
			if look, _, ok := h.startableLook(r.Context(), ws.OwnerUserID, id); ok {
				orihttp.WriteJSON(w, map[string]string{"workspace_id": id, "name": look.Agent, "look_link": look.Review()})
				return
			}
		}
		if err == nil && ws != nil && ws.ID == id && h.folderSearch != nil && h.folderSearchAllowed != nil && h.folderSearchAllowed(r, ws.OwnerUserID) {
			if ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID()); err == nil && ref != nil && ref.WorkspaceID == id {
				if kind, ok := h.folderSearch.StaffingFolderKind(r.Context(), ws.OwnerUserID, ref.Path, filesearch.WorkspaceMatch{ID: id, Link: ref.ID}); ok {
					draft := map[string]string{"workspace_id": id, "name": filepath.Base(ref.Path) + " Manager", "brief": folderagent.WorkspaceManagerBrief(kind)}
					// Only offer the known local lead on a strict Blank workspace. An
					// ordinary attachment must not replace a holder or staff a Home.
					if provenance := h.workspaceTemplateProvenance(ws); provenance != nil && provenance.TemplateID == blankWorkspaceTemplateID && !h.workspaceIsAssistantProgram(ws) && blankLeadVacant(ws) {
						draft["lead_role_id"] = blankManagerRoleID
					}
					if h.folderManager != nil {
						if rec, e := h.folderManager.Record(ws.OwnerUserID, id); e == nil {
							draft["look_state"] = string(rec.State)
						} else if errors.Is(e, folderagent.ErrNoRecord) {
							draft["look_link"] = ref.ID
						}
					}
					orihttp.WriteJSON(w, draft)
					return
				}
			}
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

// startableLook is the look a manager may start now, and how: of one of the
// three folders, or of a place Quick setup added. Neither stands in for the
// other, so one of the three whose folder has moved gets none.
func (h *Handler) startableLook(ctx context.Context, owner, id string) (folderagent.EverydayLook, func(context.Context, folderagent.EverydayLook) error, bool) {
	if look, ok := h.everydayLook(owner, id); ok && h.everydayStillOwned(look) {
		return look, h.folderManager.StartEverydayLook, true
	}
	look, ok := h.foundLook(owner, h.folderManager.EverydayHQ(ctx, owner), id)
	return look, h.folderManager.StartFoundLook, ok
}

func (h *Handler) SetFolderManagerService(service *folderagent.Service) { h.folderManager = service }

// AssignedLookRoot checks host-owned identity again before the worker walks.
func (h *Handler) AssignedLookRoot(ctx context.Context, owner, id, agent, link string) (string, string, bool) {
	if h.workspaceStore == nil || owner == "" || agent == "" || link == "" {
		return "", "", false
	}
	ws, e := h.workspaceStore.Get(id)
	if e != nil || ws == nil || ws.ID != id || ws.OwnerUserID != owner {
		return "", "", false
	}
	if strings.HasPrefix(link, documentsLinkPrefix) {
		look, ok := h.guidedDocumentsLook(ctx, ws)
		if !ok || look.verification != "" || look.link != link || look.agent != agent {
			return "", "", false
		}
		return look.root, ws.Name, true
	}
	if h.folderSearch == nil || ws.AnchorDirectoryReferenceID() != link {
		return "", "", false
	}
	instance, ok := ws.FindAgentInstance(agent, "")
	if !ok || instance.Name != agent {
		return "", "", false
	}
	if assignment, ok := ws.GetToolboxAssignment(instance.ID); ok && assignment.ToolboxID != "folder-agent-"+instance.ID {
		return "", "", false
	}
	ref, e := ws.GetDirectoryReference(link)
	if e != nil || ref == nil {
		return "", "", false
	}
	if _, ok := h.folderSearch.StaffingFolderKind(ctx, owner, ref.Path, filesearch.WorkspaceMatch{ID: id, Link: link}); !ok {
		return "", "", false
	}
	return ref.Path, ws.Name, true
}

func (h *Handler) handleFolderManagerLook(w http.ResponseWriter, r *http.Request, id string) {
	if r.Method != http.MethodPost {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}
	if h.folderManager == nil || h.workspaceStore == nil {
		_ = orihttp.RespondError(w, http.StatusServiceUnavailable, "Folder review is unavailable.")
		return
	}
	ws, e := h.workspaceStore.Get(id)
	if e != nil || ws == nil || ws.ID != id {
		_ = orihttp.RespondForbidden(w, "This folder is not available here.")
		return
	}
	var choice struct {
		Agent     string `json:"agent"`
		Link      string `json:"link"`
		Brief     string `json:"brief"`
		LocalOnly bool   `json:"local_only"`
	}
	if !orihttp.ParseJSONBody(w, r, &choice) {
		return
	}
	if strings.HasPrefix(choice.Link, "everyday:") {
		if h.everydayAllowed == nil || !h.everydayAllowed(r, ws.OwnerUserID) {
			_ = orihttp.RespondForbidden(w, "This folder is not available here.")
			return
		}
		h.everydayMu.Lock()
		defer h.everydayMu.Unlock()
		look, start, ok := h.startableLook(r.Context(), ws.OwnerUserID, id)
		if choice.LocalOnly {
			start = h.folderManager.StartLocalDocumentsLook
		}
		if !ok || look.Agent != choice.Agent || look.Review() != choice.Link || start(r.Context(), look) != nil {
			_ = orihttp.RespondError(w, http.StatusConflict, "Check the folder and manager again before starting a look.")
			return
		}
		orihttp.WriteJSON(w, map[string]string{"workspace_id": id})
		return
	}
	allowed := h.folderSearchAllowed
	if strings.HasPrefix(choice.Link, documentsLinkPrefix) {
		allowed = h.guidedLookAllowed
	}
	if allowed == nil || !allowed(r, ws.OwnerUserID) {
		_ = orihttp.RespondForbidden(w, "This folder is not available here.")
		return
	}
	if err := h.folderManager.StartAssigned(r.Context(), ws.OwnerUserID, id, choice.Agent, choice.Link, choice.Brief); err != nil {
		_ = orihttp.RespondError(w, http.StatusConflict, "Could not start the first look. Reopen the workspace to check the folder, agent and saved status.")
		return
	}
	orihttp.WriteJSON(w, map[string]string{"workspace_id": id})
}

// The ordinary anchor checker may report a foreign workspace name or the
// identity read from a portable file. Neither is an authorized Files match.
func searchableAnchorRefusal(cause *anchorPathError) *anchorPathError {
	return anchorError("folder_unavailable", "This folder cannot be used for a new workspace. No search access was granted.", cause.status)
}

// Workspace creation is already durable. Verify the actual anchor, not the
// predicted name or an arbitrary primary link, before starting the search
// effect. A failed grant is not a reason to repeat or roll back creation.
func (h *Handler) finishSearchableAnchor(ctx context.Context, ws *session.Workspace, req createWorkspaceRequest, response map[string]any) {
	partial := "Workspace created. Its folder connection could not be verified."
	if req.AllowFilenameSearch {
		partial = "Workspace created, but its search connection was not saved. Choose the same folder again in Files to retry the connection without creating another workspace."
	}
	stored, err := h.workspaceStore.Get(ws.ID)
	if err != nil || stored == nil || stored.OwnerUserID != ws.OwnerUserID {
		response["search_warning"] = partial
		return
	}
	ref, err := stored.GetDirectoryReference(stored.AnchorDirectoryReferenceID())
	if err != nil || ref == nil || ref.WorkspaceID != ws.ID || ref.Path != req.AnchorPath {
		response["search_warning"] = partial
		return
	}
	response["directory_reference_id"] = ref.ID
	source, err := h.folderSearch.BindCreated(ctx, ws.OwnerUserID, req.FolderSelection, ws.ID, ref.ID, req.AllowFilenameSearch)
	if err != nil {
		response["search_warning"] = partial
		return
	}
	if req.AllowFilenameSearch {
		response["filename_source_id"] = source.ID
	}
	h.startCreatedLook(ctx, stored, ref.ID, response)
}

// startCreatedAnchorLook starts the first look on a workspace just created on
// a folder typed or chosen in the create's own reviewed request (no filename
// search review): the folder's identity is recorded now and rechecked before
// every walk. Same conditions as startCreatedLook.
func (h *Handler) startCreatedAnchorLook(ctx context.Context, id string, response map[string]any) {
	if h.folderManager == nil || h.workspaceStore == nil {
		return
	}
	ws, err := h.workspaceStore.Get(id)
	if err != nil || ws == nil || ws.ID != id || !h.OrdinaryWorkspace(ws) || ws.SharedData[guidedPurposeKey] == documentsPurpose || !ws.IsAnchored() {
		return
	}
	lead := strings.TrimSpace(ws.EntryAgentName())
	if lead == "" {
		return
	}
	if instance, ok := ws.FindUniqueAgentInstance(lead, ""); !ok || instance == nil {
		return
	}
	if err := h.folderManager.StartCreatedAnchor(context.WithoutCancel(ctx), LinkedLookOwner(ws), ws.ID, lead); err != nil {
		return
	}
	response["look_started"] = true
}

// startCreatedLook starts the first look on a workspace just created on an
// existing folder, once it has a lead (link-folder-look PRD 5): the same look
// the Look around button starts, with the same checks. A workspace without a
// lead keeps that button; a guided Documents workspace has its own look.
func (h *Handler) startCreatedLook(ctx context.Context, ws *agentworkspace.Workspace, link string, response map[string]any) {
	if h.folderManager == nil || ws == nil || !h.OrdinaryWorkspace(ws) || ws.SharedData[guidedPurposeKey] == documentsPurpose {
		return
	}
	lead := strings.TrimSpace(ws.EntryAgentName())
	if lead == "" {
		return
	}
	if instance, ok := ws.FindUniqueAgentInstance(lead, ""); !ok || instance == nil {
		return
	}
	if err := h.folderManager.StartAssigned(context.WithoutCancel(ctx), ws.OwnerUserID, ws.ID, lead, link, folderagent.DefaultBrief); err != nil {
		return
	}
	response["look_started"] = true
}
