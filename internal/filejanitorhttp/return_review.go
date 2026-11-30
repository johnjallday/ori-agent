package filejanitorhttp

import (
	"encoding/json"
	"io"
	"net/http"

	"github.com/johnjallday/ori-agent/internal/filejanitor"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

func (h *Handler) EditWaiting(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	id, ok := h.resolveWorkspace(w, r)
	if !ok {
		return
	}
	owner, err := h.currentOwner(r.Context())
	if err != nil {
		_ = orihttp.RespondForbidden(w, "Your workspace identity is unavailable.")
		return
	}
	var b filejanitor.WaitingEdit
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
	d.DisallowUnknownFields()
	if d.Decode(&b) != nil || d.Decode(&struct{}{}) != io.EOF {
		_ = orihttp.RespondBadRequest(w, "Choose a file and a short reason.")
		return
	}
	if err := h.service.EditWaiting(r.Context(), owner, id, b); err != nil {
		h.respondDraftError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) ReturnReview(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	id, ok := h.resolveWorkspace(w, r)
	if !ok {
		return
	}
	owner, err := h.currentOwner(r.Context())
	if err != nil {
		_ = orihttp.RespondForbidden(w, "Your workspace identity is unavailable.")
		return
	}
	if r.Method == http.MethodPost {
		var b struct {
			Scan string `json:"scan"`
		}
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
		d.DisallowUnknownFields()
		if d.Decode(&b) != nil || d.Decode(&struct{}{}) != io.EOF || b.Scan == "" {
			_ = orihttp.RespondBadRequest(w, "Choose the displayed scan.")
			return
		}
		err = h.service.MarkReturnReviewed(r.Context(), owner, id, b.Scan)
		if err == nil {
			w.WriteHeader(http.StatusNoContent)
			return
		}
	} else {
		v, e := h.service.ReadReturnReview(r.Context(), owner, id)
		if e == nil {
			_ = orihttp.RespondSuccess(w, map[string]any{"review": v})
			return
		}
	}
	_ = orihttp.RespondAPIError(w, http.StatusConflict, orihttp.NewAPIError("review_changed", "The scan or folder access changed. Reload the review."))
}
