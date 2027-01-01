package server

import (
	"context"
	"crypto/rand"
	_ "embed"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/homecategories"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

// This built-in Assistant skill runs only from Categories. No chat, tools,
// user instructions or additional skills join the reviewed turn.
//
//go:embed skills/categorize-folders/SKILL.md
var categorizeFoldersSkill string

//go:embed skills/match-folders/SKILL.md
var matchFoldersSkill string

// The revision pins all the choices shown in the preview. The person can
// send a subset once. Keep no names, paths or replies in the receipt.
type categoryTarget struct {
	binding              personalassistant.KnowledgeBinding
	revision, model, pin string
	discover             bool
}

type categoryReceipt struct {
	target    categoryTarget
	key       string
	expires   time.Time
	remaining []homecategories.Selection
}

type categoryReviews struct {
	mu      sync.Mutex
	pending []categoryReceipt
}

func (c *categoryReviews) issue(target categoryTarget, remaining []homecategories.Selection) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	key := rand.Text()
	if len(c.pending) == 16 {
		c.pending = slices.Delete(c.pending, 0, 1)
	}
	c.pending = append(c.pending, categoryReceipt{target, key, time.Now().Add(5 * time.Minute), remaining})
	return key
}

func (c *categoryReviews) consume(key string, target categoryTarget, continuation bool) ([]homecategories.Selection, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for i, receipt := range c.pending {
		if receipt.key == key {
			c.pending = slices.Delete(c.pending, i, i+1)
			if receipt.target != target || !time.Now().Before(receipt.expires) || continuation != (len(receipt.remaining) > 0) {
				return nil, false
			}
			return receipt.remaining, true
		}
	}
	return nil, false
}

func (s *Server) refineHomeCategories(w http.ResponseWriter, r *http.Request, binding personalassistant.KnowledgeBinding, d homecategories.Document, action, key string, selection homecategories.Selection) {
	ctx := r.Context()
	owner := binding.UserID
	discover := strings.HasPrefix(action, "discover")
	var options homecategories.Refinement
	skill := categorizeFoldersSkill
	if discover {
		options = d.Refinement()
	} else {
		options = d.MatchOptions()
		skill = matchFoldersSkill
		if len(options.Categories) == 0 {
			orihttp.BadRequest(w, "Save a category before matching folders.")
			return
		}
	}
	if d.Review.Revision == "" || len(options.Folders) == 0 {
		_ = orihttp.RespondBadRequest(w, "No eligible folder names. Your manual choices stay in place.")
		return
	}
	reader, ok := s.Handlers.Session.CategoryReader(ctx, owner)
	if !ok {
		orihttp.ServiceUnavailable(w, "Your Assistant needs a model that can work without tools or chat history. You can still group folders by hand.")
		return
	}
	target := categoryTarget{binding, d.Review.Revision, reader.Model, reader.Pin, discover}
	if strings.HasSuffix(action, "-preview") {
		orihttp.Success(w, map[string]any{"model": reader.Model, "review": s.categoryReviews.issue(target, nil), "options": options})
		return
	}
	// The first request fixes the entire selection. Subsequent calls can
	// only consume the next batch, never extend or replace the approval.
	next := strings.HasSuffix(action, "-next")
	var batches []homecategories.Selection
	if !next {
		var err error
		batches, err = options.Batches(selection)
		if err != nil {
			orihttp.BadRequest(w, "Choose ungrouped folders from the preview.")
			return
		}
	} else if len(selection.IDs) != 0 || selection.Categories || selection.Examples || selection.RetrySmaller || len(selection.Targets) > 0 {
		orihttp.BadRequest(w, "Start a new review to change the selected names.")
		return
	}
	const changed = "This review is out of date. Check the folders and Assistant model again."
	remaining, ok := s.categoryReviews.consume(key, target, next)
	if !ok {
		orihttp.Conflict(w, changed)
		return
	}
	if next {
		batches = remaining
	}
	batch := batches[0]
	payload, err := options.Payload(batch)
	if err != nil {
		orihttp.Conflict(w, changed)
		return
	}
	stillCurrent := func() bool {
		current, _, err := s.Storage.PersonalAssistant.ActiveLocalIdentity(ctx, owner)
		if err != nil || current != binding {
			return false
		}
		store := homecategories.Store{DB: s.Storage.SessionStore.DB().DB}
		saved, err := store.Read(ctx, homecategories.Scope(owner, binding.HQWorkspaceID, binding.AssistantID))
		return err == nil && saved.Review.Revision == target.revision
	}
	if !stillCurrent() {
		orihttp.Conflict(w, changed)
		return
	}
	turn, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	reply, err := reader.Ask(turn, skill, payload)
	if ctx.Err() != nil {
		return
	}
	limited := categoryRequestLimited(turn, reply, err)
	if !limited && (err != nil || turn.Err() != nil || reply == nil || len(reply.ToolCalls) != 0) {
		orihttp.ServiceUnavailable(w, "Your Assistant couldn’t suggest categories. Your grouping hasn’t changed.")
		return
	}
	latest, ok := s.Handlers.Session.CategoryReader(ctx, owner)
	if !ok || reader.Model != latest.Model || reader.Pin != latest.Pin || !stillCurrent() {
		orihttp.Conflict(w, changed)
		return
	}
	// Return a continuation for each call, even after a limit. Stop cancels
	// the remaining work and every request rechecks the approved destination.
	result := map[string]any{}
	pending := batches[1:]
	if limited {
		smaller := batch.SmallerBatches()
		if len(smaller) == 0 {
			orihttp.ServiceUnavailable(w, "The request was too long or timed out. Try fewer folder names.")
			return
		}
		result["retry_count"] = len(smaller)
		pending = append(smaller, pending...)
	} else {
		var rows any
		if discover {
			rows, err = homecategories.ParseIdeas(reply.Content)
		} else {
			rows, err = options.ParseMatches(batch, reply.Content)
		}
		if err != nil {
			orihttp.ServiceUnavailable(w, "The suggestions couldn’t be verified. Your grouping hasn’t changed.")
			return
		}
		result["suggestions"] = rows
		result["reviewed"] = len(batch.IDs)
	}
	if len(pending) > 0 {
		result["next"] = s.categoryReviews.issue(target, pending)
	}
	orihttp.Success(w, result)
}

func categoryRequestLimited(turn context.Context, reply *llm.ChatResponse, err error) bool {
	if reply != nil && len(reply.ToolCalls) != 0 {
		return false
	}
	if failure, ok := llm.AsProviderError(err); ok {
		return failure.Category == llm.CategoryContextLength || failure.Category == llm.CategoryTimeout
	}
	if err != nil || reply == nil {
		return errors.Is(err, context.DeadlineExceeded) || errors.Is(turn.Err(), context.DeadlineExceeded)
	}
	switch strings.ToLower(reply.FinishReason) {
	case llm.FinishReasonLength, "max_tokens", "model_context_window_exceeded":
		return true
	}
	return false
}
