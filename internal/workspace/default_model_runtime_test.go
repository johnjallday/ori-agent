package workspace

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/types"
)

// defaultModelAgents are an agent hired without a model, one saved with the
// store's old placeholder, and one with a model of its own.
func defaultModelAgents() *resolverAgentStoreStub {
	return &resolverAgentStoreStub{agents: map[string]*agent.Agent{
		"Hired":  {Settings: types.Settings{}},
		"Legacy": {Settings: types.Settings{Model: types.LegacyPlaceholderModel}},
		"Chosen": {Settings: types.Settings{Provider: "gemini", Model: "gemini-x"}},
	}}
}

// "Use app default": the resolver puts Ori's default model on an agent with
// none of its own, reads it at each resolution, and never changes the store.
func TestAgentRuntimeResolver_AnAgentWithoutAModelRunsOnOrisDefault(t *testing.T) {
	agents := defaultModelAgents()
	resolver := NewAgentRuntimeResolver(agents, nil, nil, nil)
	provider, model := "", ""
	resolver.SetDefaultModel(func() (string, string) { return provider, model })

	resolved, err := resolver.ResolveAgentDefinition("Hired", "")
	if err != nil {
		t.Fatal(err)
	}
	if resolved.Agent.Settings.Model != "" || resolved.Agent.Settings.Provider != "" {
		t.Fatalf("with no default the agent still has no model, got %+v", resolved.Agent.Settings)
	}

	// A default set later applies at once.
	provider, model = "claude", "claude-sonnet-5-5"
	for name, want := range map[string]string{
		"Hired":  "claude/claude-sonnet-5-5",
		"Legacy": "claude/claude-sonnet-5-5",
		"Chosen": "gemini/gemini-x",
	} {
		resolved, err := resolver.ResolveAgentForTask(name, Task{})
		if err != nil {
			t.Fatal(err)
		}
		if got := resolved.Agent.Settings.Provider + "/" + resolved.Agent.Settings.Model; got != want {
			t.Fatalf("%s resolves on %s, want %s", name, got, want)
		}
	}
	if agents.agents["Hired"].Settings.Model != "" || agents.agents["Legacy"].Settings.Model != types.LegacyPlaceholderModel {
		t.Fatal("resolving must not change the saved agents")
	}
}

// Ticket runs take the default the same way, also without a runtime resolver,
// and copy a store-backed agent before changing its settings.
func TestLLMTaskHandler_AnAgentWithoutAModelRunsOnOrisDefault(t *testing.T) {
	agents := defaultModelAgents()
	h := NewLLMTaskHandler(agents, llm.NewFactory(), nil)
	h.SetDefaultModel(func() (string, string) { return "claude", "claude-sonnet-5-5" })
	resolved, err := h.resolveExecutionAgent("Hired", Task{})
	if err != nil {
		t.Fatal(err)
	}
	if resolved.Settings.Provider != "claude" || resolved.Settings.Model != "claude-sonnet-5-5" {
		t.Fatalf("settings = %+v", resolved.Settings)
	}
	if resolved.Agent == agents.agents["Hired"] || agents.agents["Hired"].Settings.Model != "" {
		t.Fatal("the stored agent was changed")
	}
	if name := h.getProviderForAgent(resolved.Settings.Provider, resolved.Settings.Model); name != "claude" {
		t.Fatalf("provider = %q", name)
	}
	chosen, err := h.resolveExecutionAgent("Chosen", Task{})
	if err != nil || chosen.Agent != agents.agents["Chosen"] {
		t.Fatalf("an agent with its own model is used as it is: %v", err)
	}
}

// With no model and no default, a ticket is blocked with a way to choose one,
// instead of a request with no model sent to OpenAI.
func TestLLMTaskHandler_NoModelAndNoDefaultBlocksTheTicket(t *testing.T) {
	h := NewLLMTaskHandler(defaultModelAgents(), llm.NewFactory(), nil)
	h.SetDefaultModel(func() (string, string) { return "", "" })
	_, err := h.ExecuteTask(context.Background(), "Hired", Task{ID: "t1", Description: "Summarize the folder"})
	var blocked *TaskBlockedError
	if !errors.As(err, &blocked) || blocked.ReasonCode != RecipeNoModel ||
		!strings.Contains(blocked.Reason, "Hired has no model, and Ori has no default model yet.") ||
		blocked.Repair == nil || blocked.Repair.Code != "choose_agent_model" {
		t.Fatalf("err = %v (%+v)", err, blocked)
	}
}
