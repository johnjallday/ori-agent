package workspace

import (
	"errors"
	"net/http"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

type missionOfferSelection struct {
	RunID    string   `json:"run_id"`
	Selected []string `json:"selected"`
	Revision string   `json:"revision"`
}

func latestSuccessfulMission(ws *Workspace) *MissionRunRecord {
	for i := range ws.MissionRuns {
		if ws.MissionRuns[i].Succeeded {
			return &ws.MissionRuns[i]
		}
	}
	return nil
}

// Use checks the same snapshot as the card under the workspace update lock.
// Neither charter text nor rules are taken from the posted selection.
func (h *HTTPHandler) useMissionOffer(w http.ResponseWriter, wsID string, selection missionOfferSelection) {
	changed := false
	err := h.store.Update(wsID, func(ws *Workspace) error {
		run := latestSuccessfulMission(ws)
		if selection.RunID == "" || run == nil || run.RunID != selection.RunID || run.OfferUsed || run.GoalDigest != GoalDigest(ws.Mission) {
			return ErrProposalGone
		}
		charter := run.SuggestedCharter != "" && len(ParseGoalCharter(ws.Mission).Present) == 0
		if !charter && !run.HasRuleOffer {
			return ErrProposalGone
		}
		if len(selection.Selected) > 0 {
			if !run.HasRuleOffer || h.folderResolver == nil {
				return ErrProposalGone
			}
			if err := NewMemoryStore(h.folderResolver).AcceptRuleProposals(wsID, selection.Revision, ProposalFromRun, run.RunID, selection.Selected, nil); err != nil {
				return err
			}
		}
		if charter {
			ws.Mission = StripGoalHints(run.SuggestedCharter)
			changed = true
		}
		run.OfferUsed = true
		return nil
	})
	if err != nil {
		message := err.Error()
		if errors.Is(err, ErrRulesFull) {
			message = RulesFullSentence
		}
		_ = orihttp.RespondAPIError(w, http.StatusConflict, orihttp.NewAPIError("goal_offer_not_saved", message))
		return
	}
	if changed && h.eventBus != nil {
		h.eventBus.Publish(Event{Type: EventGoalCharterChanged, WorkspaceID: wsID, Source: "api"})
	}
	orihttp.WriteJSON(w, map[string]bool{"used": true})
}
