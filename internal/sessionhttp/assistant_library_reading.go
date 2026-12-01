package sessionhttp

import (
	"errors"
	"net/http"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
)

// The owner's side of a Home's readings (docs/architecture/home-sheet.md): see
// them, confirm a suggestion's ticked rulings, put something back, clear one.
// Every branch is named by an ID the server issued; no path is accepted.

// GetAssistantLibraryReadings handles
// GET /api/workspaces/{workspaceID}/assistant-program/library/readings.
func (h *Handler) GetAssistantLibraryReadings(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	if r.URL.RawQuery != "" {
		_ = orihttp.RespondBadRequest(w, "Invalid library readings request")
		return
	}
	view, err := h.assistantLibraryStore().Readings(scope)
	if err != nil {
		respondLibraryReadError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, view)
}

// ConfirmAssistantLibraryReading handles
// POST …/library/roots/{rootID}/reading/confirm.
func (h *Handler) ConfirmAssistantLibraryReading(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request struct {
		SuggestionID   string   `json:"suggestion_id"`
		RulingIDs      []string `json:"ruling_ids"`
		IdempotencyKey string   `json:"idempotency_key"`
		Confirm        bool     `json:"confirm"`
	}
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if !request.Confirm {
		_ = orihttp.RespondBadRequest(w, "Confirm the reading")
		return
	}
	if !h.libraryRootExists(w, scope, r.PathValue("rootID")) {
		return
	}
	result, replay, err := h.assistantLibraryStore().ConfirmReading(scope, r.PathValue("rootID"), request.SuggestionID,
		request.RulingIDs, request.IdempotencyKey)
	if err != nil {
		respondLibraryReadingError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"applied": result.Applied, "declined": result.Declined,
		"out_of_date": result.OutOfDate, "replay": replay})
}

// PutBackAssistantLibraryReading handles
// POST …/library/roots/{rootID}/reading/put-back.
func (h *Handler) PutBackAssistantLibraryReading(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request struct {
		ID             string `json:"id"`
		IdempotencyKey string `json:"idempotency_key"`
	}
	if !decodeLibraryAction(w, r, &request) || !h.libraryRootExists(w, scope, r.PathValue("rootID")) {
		return
	}
	replay, err := h.assistantLibraryStore().PutBack(scope, r.PathValue("rootID"), request.ID, request.IdempotencyKey)
	if err != nil {
		respondLibraryReadingError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"replay": replay})
}

// ClearAssistantLibraryReading handles
// POST …/library/roots/{rootID}/reading/clear.
func (h *Handler) ClearAssistantLibraryReading(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request struct {
		IdempotencyKey string `json:"idempotency_key"`
		Confirm        bool   `json:"confirm"`
	}
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if !request.Confirm {
		_ = orihttp.RespondBadRequest(w, "Confirm clearing the reading")
		return
	}
	if !h.libraryRootExists(w, scope, r.PathValue("rootID")) {
		return
	}
	replay, err := h.assistantLibraryStore().ClearReading(scope, r.PathValue("rootID"), request.IdempotencyKey)
	if err != nil {
		respondLibraryReadingError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"replay": replay})
}

func respondLibraryReadingError(w http.ResponseWriter, err error) {
	if errors.Is(err, projectlibrary.ErrReadingChanged) {
		err = projectlibrary.ErrConflict // Re-read and review again, as for any moved review.
	}
	respondLibraryActionError(w, err)
}
