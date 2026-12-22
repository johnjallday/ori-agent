package server

import (
	"strings"

	"github.com/johnjallday/ori-agent/internal/awayreview"
	"github.com/johnjallday/ori-agent/internal/types"
)

// A folder assignment can outlive the agent's ability to take a chat turn.
// Never fall back to a global agent on a workspace lookup error.
func (b *ServerBuilder) scanManagerSettings(actor awayreview.Requester) (types.Settings, bool) {
	if b.workspaceStore == nil || b.st == nil {
		return types.Settings{}, false
	}
	ag, local, err := b.workspaceStore.GetWorkspaceAgent(actor.Workspace, actor.Agent)
	if err != nil {
		return types.Settings{}, false
	}
	if !local {
		ag, _ = b.st.GetAgent(actor.Agent)
	}
	if ag == nil || ag.Status == types.AgentStatusDisabled {
		return types.Settings{}, false
	}
	return ag.Settings, true
}

// Resolve the same settings as the requesting drawer, not Away's analyzer.
// Do not fall back on lookup failure or route a disclosure through a CLI.
func (b *ServerBuilder) chatScanProcessor(actor awayreview.Requester) awayreview.Processor {
	var none awayreview.Processor
	if b.llmFactory == nil {
		return none
	}
	name, model := b.systemModel()
	if actor.AssistantID == "" {
		settings, ok := b.scanManagerSettings(actor)
		if !ok {
			return none
		}
		settings = settings.WithDefaultModel(name, model)
		name, model = settings.Provider, settings.Model
		// The registered client is application-wide. A private OpenAI
		// account is not interchangeable with it, even at the same origin.
		if strings.EqualFold(strings.TrimSpace(name), "openai") && settings.APIKey != "" {
			return none
		}
	}
	name = strings.ToLower(strings.TrimSpace(name))
	if name == "anthropic" {
		name = "claude"
	}
	if name == "" || strings.TrimSpace(model) == "" {
		return none
	}
	provider, destination, pin := b.inboxProvider(name)
	if provider == nil {
		return none
	}
	return awayreview.Processor{Provider: destination, Model: model, Pin: pin, Chat: provider.Chat}
}
