package server

import (
	"context"
	"errors"
	"strings"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/types"
)

// Resolve only the manager's workspace copy. Never silently substitute the
// system planner, a global namesake or a CLI with access to the filesystem.
func (b *ServerBuilder) welcomePlanner(id, lead string) sessionhttp.WelcomePlanner {
	return b.localManagerPlanner(id, lead, false)
}

func (b *ServerBuilder) documentsPlanner(id, lead string) sessionhttp.WelcomePlanner {
	return b.localManagerPlanner(id, lead, true)
}

func (b *ServerBuilder) localManagerPlanner(id, lead string, resolveDefault bool) sessionhttp.WelcomePlanner {
	var none sessionhttp.WelcomePlanner
	if b.workspaceStore == nil || b.llmFactory == nil || lead == "" {
		return none
	}
	a, ok, err := b.workspaceStore.GetWorkspaceAgent(id, lead)
	if err != nil || !ok || a == nil || a.Status == types.AgentStatusDisabled || a.Settings.APIKey != "" {
		return none
	}
	settings, limit := a.Settings, 1200
	if resolveDefault {
		// A Documents guide holds up to six sections and three questions. An
		// answer cut off at the limit is refused as incomplete.
		limit = 3000
		settings = settings.WithDefaultModel(b.systemModel())
		if settings.UsesDefaultModel() {
			return none
		}
		// Preview must not probe model servers to guess a destination.
		settings.Provider = workspaceBuildProviderName(nil, settings.Provider, settings.Model)
		if settings.Provider == "" {
			return none
		}
	}
	return b.managerPlanner(lead, settings, limit)
}

// Shared by the manual interview and the Assistant project card. Resolve the
// exact destination for disclosure before a workspace exists, then again on use.
func (b *ServerBuilder) managerPlanner(lead string, settings types.Settings, limit int) sessionhttp.WelcomePlanner {
	var none sessionhttp.WelcomePlanner
	if b.llmFactory == nil || settings.APIKey != "" || lead == "" {
		return none
	}
	provider := strings.ToLower(strings.TrimSpace(settings.Provider))
	if provider == "anthropic" {
		provider = "claude"
	}
	model := strings.TrimSpace(settings.Model)
	if provider == "codex" {
		if model == "" {
			return sessionhttp.WelcomePlanner{Reason: "Choose a Codex model for this manager before planning."}
		}
		raw, _ := b.llmFactory.GetProvider(provider)
		codex, _ := raw.(*llm.CodexProvider)
		review, reason := reviewCodexText(codex, settings)
		if reason != "" {
			return sessionhttp.WelcomePlanner{Reason: reason}
		}
		return sessionhttp.WelcomePlanner{
			Provider: "Codex CLI (OpenAI)", Model: model, Pin: review.pin, CodexCLI: true,
			Send: func(ctx context.Context, system, payload string) (string, error) {
				reply, err := review.send(ctx, system, payload, sessionhttp.WelcomeReplyBytes)
				return llm.StripCodeFence(reply), err
			},
		}
	}
	p, destination, pin := b.inboxProvider(provider)
	if p == nil || model == "" {
		return none
	}
	if settings.MaxOutputTokens > 0 {
		limit = min(limit, settings.MaxOutputTokens)
	}
	return sessionhttp.WelcomePlanner{Provider: destination, Model: model, Pin: pin, Send: func(ctx context.Context, system, payload string) (string, error) {
		response, err := p.Chat(ctx, llm.ChatRequest{
			Model: model, ProviderConfiguration: pin, Isolated: true, SingleAttempt: true, MaxTokens: limit,
			SystemPrompt: system, Messages: []llm.Message{llm.NewUserMessage(payload)},
		})
		if response != nil && b.costTracker != nil && response.Usage.TotalTokens > 0 {
			if trackErr := b.costTracker.TrackUsage(provider, model, lead, response.Usage, ""); trackErr != nil {
				logger.Warn("Failed to track planning usage", logger.Fields{"error": trackErr})
			}
		}
		if err != nil || response == nil || len(response.ToolCalls) != 0 || (!strings.EqualFold(response.FinishReason, llm.FinishReasonStop) && response.FinishReason != "end_turn") {
			return "", errors.New("no complete planning reply")
		}
		return llm.StripCodeFence(response.Content), nil
	}}
}
