package server

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/awayreview"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/types"
)

func TestChatScanRequiresEnabledManagerAndNeverSubstitutesAnAccount(t *testing.T) {
	t.Setenv("OPENAI_BASE_URL", "")
	settings := types.Settings{Provider: "openai", Model: "test"}
	b, id := suggestionLeadWith(t, settings)
	actor := awayreview.Requester{Agent: "Avery", Workspace: id}
	b.llmFactory.Register("openai", llm.NewOpenAIProvider(llm.ProviderConfig{APIKey: "test-default"}))
	if b.chatScanProcessor(actor).Chat == nil {
		t.Fatal("registered account unavailable")
	}
	settings.APIKey = "test-private"
	profile := &agent.Agent{Settings: settings}
	if err := b.workspaceStore.SaveWorkspaceAgent(id, actor.Agent, profile); err != nil {
		t.Fatal(err)
	}
	if b.chatScanProcessor(actor).Chat != nil {
		t.Fatal("used app account for a private manager")
	}
	profile.Status = types.AgentStatusDisabled
	if err := b.workspaceStore.SaveWorkspaceAgent(id, actor.Agent, profile); err != nil {
		t.Fatal(err)
	}
	if _, ok := b.scanManagerSettings(actor); ok {
		t.Fatal("disabled manager")
	}
}
