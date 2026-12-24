package server

import (
	"context"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/logger"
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
	if t.builder.lookModels.held(workspaceID) && !t.builder.lookModels.allows(workspaceID, t.builder.toolLookPin(workspaceID, agentName)) {
		return nil, ref, errLookModelChanged
	}
	return folderlook.Chat(chat), ref, nil
}

// documentsNames is one names-only request, ready but for its names.
type documentsNames struct {
	name     string
	provider llm.Provider
	req      llm.ChatRequest
}

func (d documentsNames) pin() string { return lookModelPin(d.name, d.req.Model, d.provider) }

// documentsNamesAsk resolves the Documents manager's own model for its
// names-only review, or says why there is none. It sends nothing.
func (b *ServerBuilder) documentsNamesAsk(id, lead, prompt string) (documentsNames, error) {
	var none documentsNames
	if b.workspaceStore == nil || b.llmFactory == nil || id == "" || lead == "" {
		return none, folderlook.ErrNoModel
	}
	// Quick setup seats always have a workspace copy. Never send names to
	// a same-named global profile if the local definition is missing.
	local, found, err := b.workspaceStore.GetWorkspaceAgent(id, lead)
	if err != nil || !found || local == nil {
		return none, folderlook.ErrNoModel
	}
	settings := local.Settings.WithDefaultModel(b.systemModel())
	model := strings.TrimSpace(settings.Model)
	if settings.UsesDefaultModel() {
		return none, folderlook.ErrNoModel
	}
	name := libraryManagerProviderName(settings.Provider, model, b.llmFactory)
	if name == "" {
		return none, llm.ErrIsolationUnsupported
	}
	provider, err := b.llmFactory.GetProvider(name)
	if err != nil || provider == nil {
		return none, workspace.ErrFolderSuggestionsUnavailable
	}
	req, err := namesOnlyRequest(name, provider, settings, prompt, 900)
	if err != nil {
		return none, err
	}
	return documentsNames{name: name, provider: provider, req: req}, nil
}

// The Documents first look has the same names-only boundary as Downloads
// suggestions, not the permissions of a normal agent turn or a content review.
func (b *ServerBuilder) askDocumentsNames(ctx context.Context, id, lead, prompt, payload string) (*llm.ChatResponse, error) {
	ask, err := b.documentsNamesAsk(id, lead, prompt)
	if err != nil {
		return nil, err
	}
	if !b.lookModels.allows(id, ask.pin()) {
		return nil, folderlook.ErrModelChanged
	}
	logger.Info("Documents names go to the manager's model", logger.Fields{"workspace_id": id, "model": ask.req.Model, "provider": ask.name})
	ask.req.Messages = []llm.Message{llm.NewUserMessage(payload)}
	return ask.provider.Chat(ctx, ask.req)
}
