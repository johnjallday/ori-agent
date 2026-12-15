package server

import (
	"context"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func (t folderAgentTurns) Model(_ context.Context, workspaceID, agentName string) (folderlook.Chat, folderlook.ModelRef, error) {
	chat, ref, err := t.builder.agentToolModel(workspaceID, agentName)
	if err != nil {
		return nil, ref, err
	}
	if chat == nil {
		return nil, ref, folderlook.ErrNoModel
	}
	return folderlook.Chat(chat), ref, nil
}

// The Documents first look has the same names-only boundary as Downloads
// suggestions, not the permissions of a normal agent turn or a content review.
func (b *ServerBuilder) askDocumentsNames(ctx context.Context, id, lead, prompt, payload string) (*llm.ChatResponse, error) {
	if b.workspaceStore == nil || b.llmFactory == nil || id == "" || lead == "" {
		return nil, folderlook.ErrNoModel
	}
	// Quick setup seats always have a workspace copy. Never send names to
	// a same-named global profile if the local definition is missing.
	local, found, err := b.workspaceStore.GetWorkspaceAgent(id, lead)
	if err != nil || !found || local == nil {
		return nil, folderlook.ErrNoModel
	}
	settings := local.Settings.WithDefaultModel(b.systemModel())
	model := strings.TrimSpace(settings.Model)
	if settings.UsesDefaultModel() {
		return nil, folderlook.ErrNoModel
	}
	name := libraryManagerProviderName(settings.Provider, model, b.llmFactory)
	if name == "" {
		return nil, llm.ErrIsolationUnsupported
	}
	provider, err := b.llmFactory.GetProvider(name)
	if err != nil || provider == nil {
		return nil, workspace.ErrFolderSuggestionsUnavailable
	}
	req, err := namesOnlyRequest(name, provider, settings, prompt, 900)
	if err != nil {
		return nil, err
	}
	req.Messages = []llm.Message{llm.NewUserMessage(payload)}
	return provider.Chat(ctx, req)
}
