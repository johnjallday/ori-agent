package sessionhttp

import (
	"errors"
	"net/http"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectdesktop"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// OpenAssistantLibraryApp handles a local owner's explicit button press. It
// accepts only the expected linked child's ID, not a file, app or workspace
// route. Neither the reader nor the agents have an operation for this.
func (h *Handler) OpenAssistantLibraryApp(w http.ResponseWriter, r *http.Request) {
	if !workspace.ExactLocalOrigin(r) {
		_ = orihttp.RespondForbidden(w, "Opening a project application requires a local, same-origin request")
		return
	}
	if r.URL.RawQuery != "" {
		_ = orihttp.RespondBadRequest(w, "Opening a project application does not accept query parameters")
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
	if _, reviewed := folderdigest.ProjectAppForHome(scope.ProviderID, scope.ProgramID); !reviewed || home.Kind != "group" || !h.assistantLibraryProviderEvidence(scope, home) {
		_ = orihttp.RespondForbidden(w, "Opening a project application requires its available Home")
		return
	}
	suppressed, err := projectdesktop.RequestOpen(r.Context(), scope.ProviderID, scope.ProgramID, func() (string, error) {
		return h.assistantLibraryStore().ResolveLinkedAppFile(scope, r.PathValue("entryID"), request.WorkspaceID)
	})
	if err != nil {
		switch {
		case errors.Is(err, projectlibrary.ErrProjectLinkChanged), errors.Is(err, projectlibrary.ErrNoVerifiedFile), errors.Is(err, projectlibrary.ErrAttachmentChanged),
			errors.Is(err, projectdesktop.ErrUnsupported), errors.Is(err, projectdesktop.ErrApplication), errors.Is(err, projectdesktop.ErrAmbiguous), errors.Is(err, projectdesktop.ErrLaunch):
			_ = orihttp.RespondConflict(w, err.Error())
		default:
			_ = orihttp.RespondConflict(w, "The Home or its project is no longer available")
		}
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]bool{"suppressed": suppressed})
}
