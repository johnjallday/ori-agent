package memoryhttp

import (
	"context"
	"errors"
	"net/http"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// ReviewModel gets one isolated text turn. It cannot approve its own answer.
type ReviewModel func(context.Context, string) (string, error)

func (h *Handler) SetRuleReview(model ReviewModel, latestLook func(string) time.Time) {
	h.reviewModel = model
	h.latestLook = latestLook
}
func (h *Handler) ReviewRules(w http.ResponseWriter, r *http.Request) {
	id, ok := h.resolveWorkspace(w, r)
	if !ok {
		return
	}
	var req struct{}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	unavailable := func() {
		_ = orihttp.RespondAPIError(w, http.StatusServiceUnavailable, orihttp.NewAPIError("review_unavailable", "No usable model answered the rules review. Check the system model in Settings and try again. Nothing was changed."))
	}
	if h.reviewModel == nil || h.lookup == nil {
		unavailable()
		return
	}
	ws, err := h.lookup.Get(id)
	if err != nil || ws == nil {
		_ = orihttp.RespondNotFound(w, "workspace not found")
		return
	}
	var look time.Time
	if h.latestLook != nil {
		look = h.latestLook(id)
	}
	review, err := h.memory.BeginRuleReview(ws, true, look, time.Now())
	if errors.Is(err, workspace.ErrReviewRunning) {
		_ = orihttp.RespondAPIError(w, http.StatusConflict, orihttp.NewAPIError("review_running", "A rules review is already running. Reload Memory to see what it found."))
		return
	}
	if err != nil {
		writeRuleError(w, err, ruleActionWrite)
		return
	}
	defer review.Close()
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	answer, err := h.reviewModel(ctx, review.Snapshot())
	if err != nil {
		unavailable()
		return
	}
	if _, err = review.FinishAnswer(answer); err != nil {
		if errors.Is(err, workspace.ErrReviewAnswer) {
			_ = orihttp.RespondAPIError(w, http.StatusBadGateway, orihttp.NewAPIError("review_unreadable", "The model did not return a readable review. Nothing was changed."))
		} else {
			writeRuleError(w, err, ruleActionWrite)
		}
		return
	}
	review.Close()
	h.writeMemoryResponse(w, r, id)
}
