package sessionhttp

import (
	"errors"
	"net/http"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/llm"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

func (h *Handler) handleDocumentsPreference(w http.ResponseWriter, r *http.Request, id string) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}
	if h.folderManager == nil || h.workspaceStore == nil {
		_ = orihttp.RespondForbidden(w, "The Documents Manager is unavailable here.")
		return
	}
	ws, err := h.workspaceStore.Get(id)
	allowed := h.guidedLookAllowed
	if ws != nil && ws.SharedData[everydayRootKey] != nil && ws.SharedData[guidedPurposeKey] != documentsPurpose {
		allowed = h.everydayAllowed
	}
	if err != nil || ws == nil || ws.ID != id || allowed == nil || !allowed(r, ws.OwnerUserID) {
		_ = orihttp.RespondForbidden(w, "The Documents Manager is unavailable here.")
		return
	}
	owner, manager, ctx := ws.OwnerUserID, ws.EntryAgentName(), r.Context()
	if r.Method == http.MethodGet {
		if view, err := h.folderManager.InterviewPreference(ctx, owner, id, manager); err == nil {
			orihttp.WriteJSON(w, view)
			return
		}
	} else {
		var q struct {
			Action   string `json:"action"`
			Revision string `json:"revision"`
			Text     string `json:"text"`
			Prior    string `json:"prior,omitempty"`
		}
		if !decodeBuildBody(w, r, &q) {
			return
		}
		switch q.Action {
		case "answer":
			if reply, err := h.folderManager.AnswerInterview(ctx, owner, id, manager, q.Revision, q.Text, q.Prior); err == nil {
				orihttp.WriteJSON(w, reply)
				return
			} else if pe, ok := llm.AsProviderError(err); ok {
				_ = orihttp.RespondError(w, http.StatusServiceUnavailable, pe.Message)
				return
			} else if !errors.Is(err, folderagent.ErrWrongState) {
				_ = orihttp.RespondError(w, http.StatusServiceUnavailable, "The Manager could not draft wording. You can still review your own words.")
				return
			}
		case "forget":
			if q.Text == "" && q.Prior == "" && h.folderManager.ForgetInterviewPreference(ctx, owner, id, manager, q.Revision) == nil {
				w.WriteHeader(http.StatusNoContent)
				return
			}
		case "save":
			if h.folderManager.SaveInterviewPreference(ctx, owner, id, manager, q.Revision, q.Text) == nil {
				w.WriteHeader(http.StatusNoContent)
				return
			}
		default:
			_ = orihttp.RespondBadRequest(w, "Choose a conversation action.")
			return
		}
	}
	_ = orihttp.RespondError(w, http.StatusConflict, "The conversation could not be verified. Reopen it to check the current preference.")
}
