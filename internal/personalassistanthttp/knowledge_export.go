package personalassistanthttp

import (
	"net/http"
	"strings"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

type memoryExportRequest struct {
	Selected []personalassistant.MemorySelection `json:"selected"`
}

func (h *Handler) ExportMemory(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	var body memoryExportRequest
	if err := decodeBoundedRequest(w, r, &body); err != nil || len(body.Selected) == 0 {
		orihttp.BadRequest(w, "Choose approved memories first.")
		return
	}
	values, err := h.knowledgeReview.SelectedMemory(r.Context(), userID, body.Selected)
	if err != nil {
		writeKnowledgeReviewError(w, err)
		return
	}
	orihttp.Success(w, map[string]string{"text": "- " + strings.Join(values, "\n- ")})
}
