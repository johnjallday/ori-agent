package sessionhttp

import (
	"net/http"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
)

// Creator review and commit use the same canonical workspace store and folder
// owner view as normal guided project setup. A browser supplies only an entry
// ID and a project-file name seen during an authorized metadata scan: the
// resolver derives the exact folder from the current Home grant each time.
func (h *Handler) assistantLibraryActivator() *projectlibrary.ActivationService {
	service, _ := h.assistantLibraryActivatorWithInspector()
	return service
}

// assistantLibraryActivatorWithInspector also returns the read-only inspector
// the service reviews with, for a caller that must read eligibility first.
func (h *Handler) assistantLibraryActivatorWithInspector() (*projectlibrary.ActivationService, *projectlibrary.ActivationInspector) {
	if h == nil || h.workspaceTaskStore == nil || h.workspaceStore == nil || h.assistantLibraryRoots == nil ||
		h.installedPluginLister == nil || h.groupRequirements == nil {
		return nil, nil
	}
	owners := libraryFolderOwners{Store: h.workspaceTaskStore, folders: h.workspaceStore}
	inspector := projectlibrary.NewActivationInspector(h.assistantLibraryStore(), h.assistantLibraryRoots,
		h.installedPluginLister, owners)
	return projectlibrary.NewActivationService(inspector, func(resolver projectconnection.SelectionResolver) projectlibrary.ActivationCreator {
		creator := projectconnection.NewService(owners, resolver)
		creator.SetGroupRequirementService(h.groupRequirements)
		creator.SetCreatedWorkspaceRecorder(h.allowlistLocallyCreatedWorkspace)
		return creator
	}), inspector
}

// MoveAssistantLibraryMapSong accepts only the separate, exact linked-song
// move shown by the eligibility read. Never route this through activation.
func (h *Handler) MoveAssistantLibraryMapSong(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request struct {
		Review  string `json:"review"`
		Confirm bool   `json:"confirm"`
	}
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if !request.Confirm || len(request.Review) != 64 {
		_ = orihttp.RespondBadRequest(w, "Confirm the reviewed workspace move")
		return
	}
	_, inspector := h.assistantLibraryActivatorWithInspector()
	mover, ok := h.workspaceTaskStore.(projectconnection.ReviewedSongMover)
	if inspector == nil || !ok {
		_ = orihttp.RespondConflict(w, "Workspace moves are unavailable")
		return
	}
	owners := libraryFolderOwners{Store: h.workspaceTaskStore, folders: h.workspaceStore}
	placer := projectconnection.NewService(owners, nil)
	placer.SetCreatedWorkspaceRecorder(h.allowlistLocallyCreatedWorkspace)
	moved, err := inspector.MoveReviewedSong(scope, r.PathValue("entryID"), request.Review, placer, mover)
	if err != nil {
		_ = orihttp.RespondConflict(w, "The workspace or its group changed, or it has active work. Review the remaining moves again.")
		return
	}
	h.FollowMovedWorkspaces(r.Context(), moved)
	_ = orihttp.RespondSuccess(w, map[string]bool{"moved": true})
}

type assistantActivationReviewRequest struct {
	MapChoice     string `json:"map_choice,omitempty"`
	IfRevision    int64  `json:"if_revision"`
	ProjectFile   string `json:"project_file"`
	WorkspaceName string `json:"workspace_name"`
}

func (h *Handler) ReviewAssistantLibraryActivation(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok || !h.libraryEntryExists(w, scope, r.PathValue("entryID")) {
		return
	}
	service := h.assistantLibraryActivator()
	if service == nil {
		_ = orihttp.RespondConflict(w, "The reviewed project creator is unavailable")
		return
	}
	var request assistantActivationReviewRequest
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	review, err := service.ReviewPlacement(r.Context(), scope, r.PathValue("entryID"), request.IfRevision,
		request.ProjectFile, request.WorkspaceName, request.MapChoice)
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, review)
}

func (h *Handler) CommitAssistantLibraryActivation(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok || !h.libraryEntryExists(w, scope, r.PathValue("entryID")) {
		return
	}
	service := h.assistantLibraryActivator()
	if service == nil {
		_ = orihttp.RespondConflict(w, "The reviewed project creator is unavailable")
		return
	}
	var request libraryCommitRequest
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if !request.Confirm {
		_ = orihttp.RespondBadRequest(w, "Confirm the reviewed project setup")
		return
	}
	result, err := service.Commit(r.Context(), scope, r.PathValue("entryID"), request.ReviewToken,
		request.IdempotencyKey)
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, result)
}
