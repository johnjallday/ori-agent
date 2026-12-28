package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/config"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type memoryPreview struct {
	Allowed   bool `json:"allowed"`
	decision  config.MemoryDecision
	Provider  string                        `json:"provider"`
	Providers []string                      `json:"providers"`
	Facts     []personalassistant.MemoryFit `json:"facts"`
	Review    string                        `json:"review"`
}

// Do not use the assistant status or provider listing here. Both can
// probe model availability. This is a local simulation of an ordinary turn.
func (s *Server) memoryPreview(ctx context.Context, provider string) (*memoryPreview, error) {
	if s.Storage == nil || s.Storage.PersonalAssistant == nil || s.Core == nil || s.Core.ConfigManager == nil {
		return nil, personalassistant.ErrRepairNeeded
	}
	user := userprofile.LocalUserID
	binding, _, err := s.Storage.PersonalAssistant.ActiveLocalIdentity(ctx, user)
	if err != nil {
		return nil, err
	}
	defaultProvider, model := s.Core.ConfigManager.GetSystemModel()
	if provider == "" {
		provider = config.MemoryProvider(defaultProvider)
		if provider == "" {
			provider = "claude"
		}
	}
	provider = config.MemoryProvider(provider)
	if provider == "" {
		return nil, personalassistant.ErrConflict
	}
	adapter := personalAssistantContextAdapter{workspaces: s.Storage.WorkspaceStore, knowledge: s.Storage.PersonalAssistantKnowledge}
	work := &agenthttp.PersonalAssistantWorkContext{HQWorkspaceID: binding.HQWorkspaceID, State: "active", Sources: map[string]agenthttp.PersonalAssistantContextSource{}}
	projected := adapter.loadMemory(ctx, user, work)
	if projected == nil {
		return nil, personalassistant.ErrRepairNeeded
	}
	result := &memoryPreview{Provider: provider, Providers: config.ValidProviders(), Facts: projected.Facts}
	result.Allowed = s.Core.ConfigManager.AllowsMemory(provider)
	result.decision = config.MemoryDecision{Previous: result.Allowed, DefaultProvider: defaultProvider, DefaultModel: model}
	// A confirmation becomes stale even if the number of included facts
	// stays the same. Keep ordinary memory and identity out of the response.
	data, err := json.Marshal([]any{binding, defaultProvider, model, work.HQMemory, result})
	if err != nil {
		return nil, err
	}
	result.Review = fmt.Sprintf("%x", sha256.Sum256(data))
	return result, nil
}

func (s *Server) handleMemoryPreview(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	result, err := s.memoryPreview(r.Context(), r.URL.Query().Get("provider"))
	if err != nil {
		orihttp.ServiceUnavailable(w, "My Memory is unavailable. Check your assistant and Personal HQ in Profile.")
		return
	}
	orihttp.Success(w, result)
}

func (s *Server) reviewMemoryDecision(r *http.Request, provider, review string, allowed bool) (*config.MemoryDecision, error) {
	if !workspace.ExactLocalOrigin(r) || review == "" || provider == "" {
		return nil, config.ErrMemoryDecisionChanged
	}
	current, err := s.memoryPreview(r.Context(), provider)
	if err != nil || current.Review != review {
		return nil, config.ErrMemoryDecisionChanged
	}
	current.decision.Allowed = allowed
	return &current.decision, nil
}

func (s *Server) handleMemoryChoice(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		Provider string `json:"provider"`
		Allowed  *bool  `json:"allowed"`
		Review   string `json:"review"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if req.Allowed == nil || !workspace.ExactLocalOrigin(r) {
		orihttp.Forbidden(w, "Confirm this choice in Ori.")
		return
	}
	decision, err := s.reviewMemoryDecision(r, req.Provider, req.Review, *req.Allowed)
	if err == nil {
		err = s.Core.ConfigManager.SaveMemoryDecision(req.Provider, *decision)
	}
	if errors.Is(err, config.ErrMemoryDecisionChanged) {
		orihttp.Conflict(w, "Memory changed. Review it again.")
		return
	}
	if err != nil {
		orihttp.InternalError(w, "Could not save the memory choice.")
		return
	}
	orihttp.Success(w, map[string]bool{"saved": true})
}
