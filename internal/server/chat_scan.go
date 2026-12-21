package server

import (
	"strings"

	"github.com/johnjallday/ori-agent/internal/awayreview"
	"github.com/johnjallday/ori-agent/internal/types"
)

// Resolve the same settings as the requesting drawer, not Away's analyzer.
// Do not fall back on lookup failure or route a disclosure through a CLI.
func (b *ServerBuilder) chatScanProcessor(actor awayreview.Requester) awayreview.Processor {
	var none awayreview.Processor
	if b.llmFactory == nil {
		return none
	}
	name, model := b.systemModel()
	if actor.AssistantID == "" {
		if b.workspaceStore == nil || b.st == nil {
			return none
		}
		ag, local, err := b.workspaceStore.GetWorkspaceAgent(actor.Workspace, actor.Agent)
		if err != nil {
			return none
		}
		if !local {
			ag, _ = b.st.GetAgent(actor.Agent)
		}
		if ag == nil || ag.Status == types.AgentStatusDisabled {
			return none
		}
		settings := ag.Settings.WithDefaultModel(name, model)
		name, model = settings.Provider, settings.Model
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
