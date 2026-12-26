package sessionhttp

import (
	"errors"
	"net/http"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
)

// isMusicBase says the Home is the reviewed Music one: the only Base with a
// shortlist, ideas and references. The caller has resolved its owner.
func isMusicBase(scope projectlibrary.Scope) bool {
	return scope.ProviderID == musicProviderID && scope.ProgramID == musicProgramID
}

// SetAssistantLibraryStar handles
// POST /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/star
// {starred}. It says what the star should be, so a repeated save never
// reverses it. The song is named by its ID in this Base only. Nothing is
// opened, read, linked or created.
func (h *Handler) SetAssistantLibraryStar(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	if !isMusicBase(scope) {
		_ = orihttp.RespondNotFound(w, "Project library is unavailable")
		return
	}
	var request struct {
		Starred *bool `json:"starred"`
	}
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if request.Starred == nil {
		_ = orihttp.RespondBadRequest(w, "Invalid library request")
		return
	}
	id := r.PathValue("entryID")
	err := h.assistantLibraryStore().SetStar(scope, id, *request.Starred)
	if errors.Is(err, projectlibrary.ErrNotCurrent) {
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
			"error": "This song is not in a linked folder now. Link its folder or list its songs again to star it.", "reason": "not_current",
		})
		return
	}
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"entry_id": id, "starred": *request.Starred})
}
