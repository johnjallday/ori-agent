package server

import (
	"context"
	"crypto/rand"
	_ "embed"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/homecategories"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

// This built-in Assistant skill runs only from Categories. No chat, tools,
// user instructions or additional skills join the reviewed turn.
//
//go:embed skills/categorize-folders/SKILL.md
var categorizeFoldersSkill string

// The revision pins all the choices shown in the preview. The person can
// send a subset once. Keep no names, paths or replies in the receipt.
type categoryTarget struct {
	binding              personalassistant.KnowledgeBinding
	revision, model, pin string
}

type categoryReceipt struct {
	target  categoryTarget
	key     string
	expires time.Time
}

type categoryReviews struct {
	mu      sync.Mutex
	pending []categoryReceipt
}

func (c *categoryReviews) issue(target categoryTarget) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	key := rand.Text()
	if len(c.pending) == 16 {
		c.pending = slices.Delete(c.pending, 0, 1)
	}
	c.pending = append(c.pending, categoryReceipt{target, key, time.Now().Add(5 * time.Minute)})
	return key
}

func (c *categoryReviews) consume(key string, target categoryTarget) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for i, receipt := range c.pending {
		if receipt.key == key {
			c.pending = slices.Delete(c.pending, i, i+1)
			return receipt.target == target && time.Now().Before(receipt.expires)
		}
	}
	return false
}

func (s *Server) refineHomeCategories(w http.ResponseWriter, r *http.Request, binding personalassistant.KnowledgeBinding, d homecategories.Document, action, key string, selection homecategories.Selection) {
	ctx := r.Context()
	owner := binding.UserID
	options := d.Refinement()
	if d.Review.Revision == "" || len(options.Folders) == 0 {
		_ = orihttp.RespondBadRequest(w, "No eligible folder names. Your manual choices stay in place.")
		return
	}
	reader, ok := s.Handlers.Session.CategoryReader(ctx, owner)
	if !ok {
		orihttp.ServiceUnavailable(w, "Your Assistant needs a model that can work without tools or chat history. You can still group folders by hand.")
		return
	}
	target := categoryTarget{binding, d.Review.Revision, reader.Model, reader.Pin}
	if action == "refine-preview" {
		orihttp.Success(w, map[string]any{"model": reader.Model, "review": s.categoryReviews.issue(target), "options": options})
		return
	}
	payload, err := options.Payload(selection)
	if err != nil {
		_ = orihttp.RespondBadRequest(w, "Choose up to 20 ungrouped folders from the preview.")
		return
	}
	const changed = "This review is out of date. Check the folders and Assistant model again."
	if !s.categoryReviews.consume(key, target) {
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
	reply, err := reader.Ask(turn, categorizeFoldersSkill, payload)
	if err != nil || turn.Err() != nil || reply == nil || len(reply.ToolCalls) != 0 {
		orihttp.ServiceUnavailable(w, "Your Assistant couldn’t suggest categories. Your grouping hasn’t changed.")
		return
	}
	rows, err := selection.ParseSuggestions(reply.Content)
	if err != nil {
		orihttp.ServiceUnavailable(w, "The suggestions couldn’t be verified. Your grouping hasn’t changed.")
		return
	}
	latest, ok := s.Handlers.Session.CategoryReader(ctx, owner)
	if !ok || reader.Model != latest.Model || reader.Pin != latest.Pin || !stillCurrent() {
		orihttp.Conflict(w, changed)
		return
	}
	orihttp.Success(w, map[string]any{"suggestions": rows})
}
