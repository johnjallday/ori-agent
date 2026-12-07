package sessionhttp

import (
	"errors"
	"net/http"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectdesktop"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// OpenAssistantLibraryApp handles a local owner's explicit button press. It
// accepts the expected linked child's ID and, for a project with several files
// of its app, the name of the one the owner picked from the list this same
// route gave them: never a path, an app or a workspace route. A project with
// several files and no name is answered with that list (409, needs_choice) and
// nothing is opened. Neither the reader nor the agents have an operation for
// this.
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
		WorkspaceID  string `json:"workspace_id"`
		SelectedFile string `json:"selected_file,omitempty"`
	}
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if request.WorkspaceID == "" || len(request.WorkspaceID) > 160 {
		_ = orihttp.RespondBadRequest(w, "A linked workspace is required")
		return
	}
	// A file is named by what it is called inside the project's own folder.
	// The name is only ever compared with the server's own list of that folder.
	if len(request.SelectedFile) > 255 || request.SelectedFile == "." || request.SelectedFile == ".." ||
		strings.ContainsAny(request.SelectedFile, "/\\\x00\r\n") {
		_ = orihttp.RespondBadRequest(w, "Choose one of the project files listed for this project")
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
		return h.assistantLibraryStore().ResolveLinkedAppFile(scope, r.PathValue("entryID"), request.WorkspaceID, request.SelectedFile)
	})
	if err != nil {
		var choice *projectlibrary.AppFileChoice
		switch {
		case errors.As(err, &choice):
			names := make([]string, 0, len(choice.Files))
			for _, file := range choice.Files {
				names = append(names, file.Name)
			}
			_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
				"error": choice.Error(), "reason": LibraryOpenNeedsChoice, "needs_choice": true,
				"project_files": names, "files": choice.Files,
			})
		case errors.Is(err, projectlibrary.ErrProjectLinkChanged), errors.Is(err, projectlibrary.ErrNoVerifiedFile), errors.Is(err, projectlibrary.ErrAttachmentChanged),
			errors.Is(err, projectlibrary.ErrAppFileNotOffered),
			errors.Is(err, projectdesktop.ErrUnsupported), errors.Is(err, projectdesktop.ErrApplication), errors.Is(err, projectdesktop.ErrAmbiguous), errors.Is(err, projectdesktop.ErrLaunch):
			_ = orihttp.RespondConflict(w, err.Error())
		default:
			_ = orihttp.RespondConflict(w, "The Home or its project is no longer available")
		}
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]bool{"suppressed": suppressed})
}
