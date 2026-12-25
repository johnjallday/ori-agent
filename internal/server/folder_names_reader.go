package server

import (
	"context"
	"strings"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
)

// folderNamesTokens leaves room for a model that thinks before it answers. The
// answer itself is a few short lines.
const folderNamesTokens = 4096

// folderNamesReader is the model Quick setup asks about folder names: the
// personal assistant's own, or the default model when it runs on that. It reads
// settings and the provider registry only, because the question names the model
// before anything is allowed: no model listing, and no other model in its place.
// False means the question says nothing about the AI.
func (b *ServerBuilder) folderNamesReader(ctx context.Context, owner string) (sessionhttp.FolderNamesReader, bool) {
	var none sessionhttp.FolderNamesReader
	if b == nil || b.personalAssistantStore == nil || b.llmFactory == nil || b.st == nil {
		return none, false
	}
	// The saved relationship, not the service's projection: that one checks the
	// default model with its provider. Quick setup has verified the HQ already.
	assistant, err := b.personalAssistantStore.GetState(ctx, owner)
	if err != nil || assistant == nil || assistant.Status != personalassistant.StatusActive {
		return none, false
	}
	profile, ok := b.st.GetAgent(assistant.GlobalAgentProfileName)
	if !ok || profile == nil {
		return none, false
	}
	settings := profile.Settings.WithDefaultModel(b.systemModel())
	if settings.UsesDefaultModel() {
		return none, false
	}
	model := strings.TrimSpace(settings.Model)
	// Without the registry the name comes from the settings alone. Looking for a
	// local server that has the model would ask every one of them.
	name := workspaceBuildProviderName(nil, settings.Provider, model)
	if name == "" {
		return none, false
	}
	provider, err := b.llmFactory.GetProvider(name)
	if err != nil || provider == nil {
		return none, false
	}
	req, err := namesOnlyRequest(name, provider, settings, "", folderNamesTokens)
	if err != nil {
		return none, false
	}
	// Codex can refuse one model, or every call while it has global instructions.
	// The question must not name a model that would then never be asked.
	if checker, ok := provider.(llm.IsolatedModelChecker); ok && checker.CheckIsolatedModel(model) != nil {
		return none, false
	}
	return sessionhttp.FolderNamesReader{
		Model: model + " (" + name + ")",
		Label: lookModelLabel(providerDisplayName(name, name), model),
		Pin:   name + "\x00" + model + "\x00" + req.ProviderConfiguration,
		Ask: func(ctx context.Context, prompt, payload string) (*llm.ChatResponse, error) {
			ask := req
			ask.SystemPrompt = prompt
			ask.Messages = []llm.Message{llm.NewUserMessage(payload)}
			return provider.Chat(ctx, ask)
		},
	}, true
}
