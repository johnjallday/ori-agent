package chathttp

import (
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func claudeDefault() (string, string) { return "claude", "claude-sonnet-5-5" }

// "Use app default": an agent hired without a model talks on Ori's default
// model, and saving the turn leaves it with no model of its own, so it keeps
// following the default.
func TestResolveEffectiveAgent_AnAgentWithoutAModelTalksOnOrisDefault(t *testing.T) {
	st := newPreflightStore("Album Manager", &agent.Agent{Settings: types.Settings{}})
	h := NewHandler(st, nil)
	h.SetDefaultModel(claudeDefault)

	resolved, err := h.resolveEffectiveAgent("Album Manager", normalizedChatRouteContext{})
	if err != nil {
		t.Fatal(err)
	}
	if resolved.Settings.Provider != "claude" || resolved.Settings.Model != "claude-sonnet-5-5" {
		t.Fatalf("settings = %+v", resolved.Settings)
	}
	if name, err := resolveChatProviderName("Album Manager", resolved, nil); err != nil || name != "claude" {
		t.Fatalf("provider = %q, %v", name, err)
	}
	if err := h.persistAgent("Album Manager", resolved); err != nil {
		t.Fatal(err)
	}
	if saved, _ := st.GetAgent("Album Manager"); saved.Settings.Model != "" || saved.Settings.Provider != "" {
		t.Fatalf("the default was saved into the agent: %+v", saved.Settings)
	}
}

// Inside a workspace the resolver has already put the default on its clone;
// the turn still saves the agent without it.
func TestPersistAgent_AWorkspaceTurnOnTheDefaultKeepsTheAgentsOwnModel(t *testing.T) {
	st := newPreflightStore("Album Manager", &agent.Agent{Settings: types.Settings{Model: types.LegacyPlaceholderModel}})
	h := NewHandler(st, nil)
	h.SetDefaultModel(claudeDefault)
	h.SetRuntimeResolver(&stubChatRuntimeResolver{resolved: &workspace.ResolvedAgentRuntime{
		Agent: &agent.Agent{Settings: types.Settings{Provider: "claude", Model: "claude-sonnet-5-5"}},
	}})
	resolved, err := h.resolveEffectiveAgent("Album Manager", normalizedChatRouteContext{WorkspaceID: "album"})
	if err != nil {
		t.Fatal(err)
	}
	if err := h.persistAgent("Album Manager", resolved); err != nil {
		t.Fatal(err)
	}
	if saved, _ := st.GetAgent("Album Manager"); saved.Settings.Model != types.LegacyPlaceholderModel || saved.Settings.Provider != "" {
		t.Fatalf("saved = %+v", saved.Settings)
	}
}

// An agent with a model of its own is untouched, and so is a model the turn
// itself changed.
func TestPersistAgent_AModelOfItsOwnIsKept(t *testing.T) {
	st := newPreflightStore("Coder", &agent.Agent{Settings: types.Settings{Provider: "gemini", Model: "gemini-x"}})
	h := NewHandler(st, nil)
	h.SetDefaultModel(claudeDefault)
	resolved, err := h.resolveEffectiveAgent("Coder", normalizedChatRouteContext{})
	if err != nil || resolved.Settings.Model != "gemini-x" || resolved.ownModel != nil {
		t.Fatalf("resolved = %+v, %v", resolved, err)
	}

	hired := newPreflightStore("Album Manager", &agent.Agent{})
	h2 := NewHandler(hired, nil)
	h2.SetDefaultModel(claudeDefault)
	turn, _ := h2.resolveEffectiveAgent("Album Manager", normalizedChatRouteContext{})
	turn.Settings.Provider, turn.Settings.Model = "openai", "gpt-x"
	if err := h2.persistAgent("Album Manager", turn); err != nil {
		t.Fatal(err)
	}
	if saved, _ := hired.GetAgent("Album Manager"); saved.Settings.Model != "gpt-x" {
		t.Fatalf("a model changed during the turn was dropped: %+v", saved.Settings)
	}
}

// With no model and no default, chat says so in words a person can act on.
func TestResolveChatProviderName_NoModelAndNoDefaultSaysWhereToChooseOne(t *testing.T) {
	_, err := resolveChatProviderName("Album Manager", &resolvedChatAgent{Agent: &agent.Agent{}}, nil)
	if err == nil || !strings.Contains(err.Error(), "Album Manager has no model, and Ori has no default model yet.") {
		t.Fatalf("err = %v", err)
	}
}
