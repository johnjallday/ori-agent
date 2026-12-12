package server

import (
	"context"
	"strings"

	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/llm"
)

// Resolve only explicit Manager settings. Provider discovery, model fallback,
// agent chat history and tools must never participate in a library answer.
func (b *ServerBuilder) libraryModel(id, lead string) filesearch.LibraryModel {
	var zero filesearch.LibraryModel
	if b.llmFactory == nil || b.workspaceStore == nil {
		return zero
	}
	agent, found, err := b.workspaceStore.GetWorkspaceAgent(id, lead)
	if err != nil || !found || agent == nil {
		return zero
	}
	provider := strings.ToLower(strings.TrimSpace(agent.Settings.Provider))
	if provider == "anthropic" {
		provider = "claude"
	}
	model := strings.TrimSpace(agent.Settings.Model)
	if provider == "" || model == "" {
		return zero
	}
	raw, err := b.llmFactory.GetProvider(provider)
	p, ok := raw.(llm.BoundedTextProvider)
	if err != nil || !ok || !p.Capabilities().SupportsIsolatedChat {
		return zero
	}
	destination, pin := llm.ReviewedTextDestination(p)
	return filesearch.LibraryModel{Provider: destination, Model: model, Pin: pin, Send: func(ctx context.Context, system, payload string) (string, error) {
		response, err := p.Chat(ctx, llm.ChatRequest{Model: model, ProviderConfiguration: pin, SystemPrompt: system, Messages: []llm.Message{llm.NewUserMessage(payload)}, Isolated: true, SingleAttempt: true, MaxTokens: 1200})
		if err != nil || response == nil || len(response.ToolCalls) != 0 || response.FinishReason != llm.FinishReasonStop {
			return "", filesearch.ErrLibraryAnswer
		}
		return response.Content, nil
	}}
}

func (b *ServerBuilder) libraryDestinations(owner string) []filesearch.LibraryDestination {
	projects := secondBrainProjectTickets{b: b}
	var out []filesearch.LibraryDestination
	for _, place := range projects.Choices(owner) {
		if projects.Available(owner, place.ID) {
			out = append(out, filesearch.LibraryDestination{ID: place.ID, Name: place.Name, Slug: place.Slug})
		}
	}
	return out
}
func (b *ServerBuilder) libraryPreference(ctx context.Context, owner, id, lead string) string {
	if b.folderAgentService != nil {
		if p, err := b.folderAgentService.InterviewPreference(ctx, owner, id, lead); err == nil {
			return p.Text
		}
	}
	return ""
}
