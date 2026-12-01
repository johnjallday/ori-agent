package sessionhttp

import (
	"errors"
	"net/http"
	"strings"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
)

// FillAssistantLibrarySheet handles
// POST /api/workspaces/{workspaceID}/assistant-program/library/fill
// {request_id}: the owner asks the Home's app assistant to fill in every row
// that needs it (docs/architecture/home-sheet.md). No model of the manager's is
// called, nothing is scanned, and a retried request_id returns the request it
// first made. The answer is what the Home shows.
func (h *Handler) FillAssistantLibrarySheet(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request struct {
		RequestID string `json:"request_id"`
	}
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if id := strings.TrimSpace(request.RequestID); id == "" || id != request.RequestID || len(id) > 100 {
		_ = orihttp.RespondBadRequest(w, "Invalid library request")
		return
	}
	runner := h.FillRunner()
	if runner == nil {
		_ = orihttp.RespondNotFound(w, "Project library is unavailable")
		return
	}
	_, err := runner.Request(r.Context(), scope, projectlibrary.FillAsk{StartedBy: projectlibrary.FillByOwner, RequestKey: "owner:" + request.RequestID})
	if errors.Is(err, projectlibrary.ErrFillRefused) {
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
			"error": "Nothing can be filled in here now", "reason": "fill_refused"})
		return
	}
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"fill": runner.Status(scope)})
}
