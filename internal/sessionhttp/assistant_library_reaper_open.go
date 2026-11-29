package sessionhttp

import (
	"errors"
	"net/http"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/reaperdesktop"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// OpenAssistantLibraryRPP handles a local owner's explicit button press. It
// accepts only the expected linked child's ID, not a file, app or workspace
// route. Neither the reader nor the agents have an operation for this.
func (h *Handler) OpenAssistantLibraryRPP(w http.ResponseWriter, r *http.Request) {
	if !workspace.ExactLocalOrigin(r) {
		_ = orihttp.RespondForbidden(w, "Open in REAPER requires a local, same-origin request")
		return
	}
	if r.URL.RawQuery != "" {
		_ = orihttp.RespondBadRequest(w, "Open in REAPER does not accept query parameters")
		return
	}
	var request struct {
		WorkspaceID string `json:"workspace_id"`
	}
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if request.WorkspaceID == "" || len(request.WorkspaceID) > 160 {
		_ = orihttp.RespondBadRequest(w, "A linked workspace is required")
		return
	}
	scope, home, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	if home.Kind != "group" || scope.ProviderID != "music-project-management" || scope.ProgramID != "music-producer-assistant" || !h.assistantLibraryProviderEvidence(scope, home) {
		_ = orihttp.RespondForbidden(w, "Open in REAPER requires the available Music Home")
		return
	}
	suppressed, err := reaperdesktop.RequestOpen(r.Context(), func() (string, error) {
		return h.assistantLibraryStore().ResolveLinkedRPP(scope, r.PathValue("entryID"), request.WorkspaceID)
	})
	if err != nil {
		switch {
		case errors.Is(err, projectlibrary.ErrProjectLinkChanged), errors.Is(err, projectlibrary.ErrNoVerifiedRPP), errors.Is(err, projectlibrary.ErrRPPChanged),
			errors.Is(err, reaperdesktop.ErrUnsupported), errors.Is(err, reaperdesktop.ErrApplication), errors.Is(err, reaperdesktop.ErrAmbiguous), errors.Is(err, reaperdesktop.ErrLaunch):
			_ = orihttp.RespondConflict(w, err.Error())
		default:
			_ = orihttp.RespondConflict(w, "The Music Home or its project is no longer available")
		}
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]bool{"suppressed": suppressed})
}
