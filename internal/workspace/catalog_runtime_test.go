package workspace

import (
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/types"
)

func TestCatalogOnlyRefusesGeneralRuntimeWithoutDisablingSong(t *testing.T) {
	allow := true
	shared := &agent.Agent{Role: types.RoleCLIAgent, Settings: types.Settings{Model: "sonnet", Provider: "claude_code", AllowNativeMCPTools: &allow}}
	agents := &resolverAgentStoreStub{agents: map[string]*agent.Agent{"Guide": shared}}
	studio := &Workspace{ID: "studio", AllowNativeMCPCLI: true, AgentInstances: []AgentInstance{{ID: "seat", Name: "Guide", RoleID: "reaper-studio-assistant", CatalogOnly: true}}}
	song := &Workspace{ID: "song", AgentInstances: []AgentInstance{{ID: "lead", Name: "Guide", RoleID: "reaper-assistant"}}}
	workspaces := newTestWorkspaceStore(t, studio, song)
	registry := &runtimeRegistryStub{}
	resolver := NewAgentRuntimeResolver(agents, workspaces, registry, &templateLookupStub{})
	if result, err := resolver.ResolveAgentForWorkspace("Guide", studio.ID, "other-node"); !errors.Is(err, ErrCatalogOnlyRuntime) || result != nil || len(registry.configs) != 0 {
		t.Fatal("Studio resolved general tools", result, err)
	}
	// A stripped-down ticket handler must not fall through to the root either.
	handler := NewLLMTaskHandler(agents, nil, workspaces)
	if result, err := handler.resolveExecutionAgent("Guide", Task{WorkspaceID: studio.ID}); !errors.Is(err, ErrCatalogOnlyRuntime) || result != nil {
		t.Fatal("Studio resolved ticket runtime", result, err)
	}
	if result, err := handler.resolveExecutionAgent("Guide", Task{WorkspaceID: song.ID}); err != nil || result == nil || !shared.Settings.IsNativeMCPToolsAllowed() {
		t.Fatal("Studio restriction changed the song or shared definition", result, err)
	}
}
