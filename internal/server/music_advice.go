package server

import (
	"context"
	"strings"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/types"
)

// Resolve only the bound local profile. Never fall back to a general chat
// turn, or query other providers about the person's choice of model.
func (b *ServerBuilder) musicAdviceModel(a projectlibrary.ManagerAuthority) (sessionhttp.MusicAdviceModel, bool) {
	var none sessionhttp.MusicAdviceModel
	if b.workspaceStore == nil || b.llmFactory == nil {
		return none, false
	}
	local, found, err := b.workspaceStore.GetWorkspaceAgent(a.HomeID, a.AgentName)
	if err != nil || !found || local == nil || local.Status == types.AgentStatusDisabled {
		return none, false
	}
	settings := local.Settings.WithDefaultModel(b.systemModel())
	model := strings.TrimSpace(settings.Model)
	if settings.UsesDefaultModel() || model == "" {
		return none, false
	}
	name := workspaceBuildProviderName(nil, settings.Provider, model)
	if name == "" {
		return none, false
	}
	provider, err := b.llmFactory.GetProvider(name)
	if err != nil || provider == nil {
		return none, false
	}
	return isolatedMusicModel(name, provider, settings)
}

func isolatedMusicModel(name string, provider llm.Provider, settings types.Settings) (sessionhttp.MusicAdviceModel, bool) {
	var none sessionhttp.MusicAdviceModel
	req, err := namesOnlyRequest(name, provider, settings, "", 4096)
	if err != nil {
		return none, false
	}
	if checker, ok := provider.(llm.IsolatedModelChecker); ok && checker.CheckIsolatedModel(req.Model) != nil {
		return none, false
	}
	model := sessionhttp.MusicAdviceModel{Provider: name, Model: req.Model}
	if name == "codex" {
		p, ok := provider.(*llm.CodexProvider)
		if !ok {
			return none, false
		}
		review, problem := reviewCodexText(p, settings)
		if problem != "" {
			return none, false
		}
		model.Pin, model.Ask = review.pin, review.send
	} else {
		model.Pin = req.ProviderConfiguration + "\x00" + req.ReasoningEffort
		model.MaxTokens = req.MaxTokens
		// LM Studio supports constrained decoding. The same strict reply
		// validation still applies, including the actual offered range.
		if name == "lmstudio" {
			req.ResponseSchema = map[string]any{
				"type": "object", "additionalProperties": false,
				"properties": map[string]any{
					"song":   map[string]any{"type": "integer"},
					"reason": map[string]any{"type": "string"},
				},
				"required": []string{"song", "reason"},
			}
		}
		model.Ask = func(ctx context.Context, system, payload string, limit int) (string, error) {
			ask := req
			ask.SystemPrompt = system
			ask.Messages = []llm.Message{llm.NewUserMessage(payload)}
			response, err := provider.Chat(ctx, ask)
			if err != nil || response == nil || len(response.ToolCalls) != 0 || len(response.Content) > limit {
				return "", projectlibrary.ErrUnavailable
			}
			return response.Content, nil
		}
	}
	return model, true
}
