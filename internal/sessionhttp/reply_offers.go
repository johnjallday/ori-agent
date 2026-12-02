package sessionhttp

import (
	"net/http"
	"strings"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
)

// handleReplyOfferDismiss handles POST /api/sessions/{id}/reply-offer/dismiss:
// "Not now" on the offer an entry agent attached to one reply (PRD
// keep-reply-as-note FR38). It records only that the offer was dismissed, so
// it does not come back after a reload (FR40). Nothing is sent and no model
// turn runs. Dismissing an offer that is already dismissed, or one that does
// not exist, is not an error: either way the offer is not shown.
func (h *Handler) handleReplyOfferDismiss(w http.ResponseWriter, r *http.Request, sessionID string) {
	if r.Method != http.MethodPost {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}
	var req struct {
		MessageID string `json:"message_id"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	sessionID, messageID := strings.TrimSpace(sessionID), strings.TrimSpace(req.MessageID)
	if !isReplyNoteToken(sessionID) || !isReplyNoteToken(messageID) {
		_ = orihttp.RespondBadRequest(w, "Choose the offer to dismiss.")
		return
	}
	marks, ok := h.replyMarks()
	if !ok {
		_ = orihttp.RespondJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "offer_unavailable", "message": "The offer could not be dismissed right now."})
		return
	}
	dismissed, err := marks.DismissReplyOffer(r.Context(), sessionID, messageID)
	if err != nil {
		logger.Warn("Reply offer could not be dismissed", logger.Fields{"session_id": sessionID, "message_id": messageID, "error": err})
		_ = orihttp.RespondJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "offer_unavailable", "message": "The offer could not be dismissed right now."})
		return
	}
	orihttp.WriteJSON(w, map[string]any{"dismissed": dismissed})
}
