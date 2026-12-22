package workspace

import (
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/mcp"
)

// A CLI is told the names a server requires, never Ori's value for one, and only
// those the server's configuration does not set itself.
func TestResolveNativeMCPSpecs_NamesWhatTheConfigurationLeavesToOri(t *testing.T) {
	t.Setenv("DEMO_TOOL_TOKEN", "from-ori")
	registry := mcp.NewRegistry()
	if err := registry.AddServer(mcp.ServerConfig{
		Name: "report", Command: "/bin/true",
		Env:         map[string]string{"DEMO_SET": "configured", "DEMO_BLANK": ""},
		EnvRequired: map[string]string{"DEMO_TOOL_TOKEN": "a token", "DEMO_OTHER": "another", "DEMO_SET": "set", "DEMO_BLANK": "blank"},
	}); err != nil {
		t.Fatal(err)
	}
	specs := (&LLMTaskHandler{mcpRegistry: registry}).resolveNativeMCPSpecs(&resolvedTaskAgent{MCPServers: []string{"report"}})
	if len(specs) != 1 {
		t.Fatalf("specs = %+v", specs)
	}
	if want := []string{"DEMO_OTHER", "DEMO_TOOL_TOKEN"}; !slices.Equal(specs[0].RequiredEnv, want) {
		t.Errorf("RequiredEnv = %v, want %v", specs[0].RequiredEnv, want)
	}
	if _, found := specs[0].Env["DEMO_TOOL_TOKEN"]; found || len(specs[0].Env) != 2 {
		t.Errorf("Env = %v, want only what the configuration sets", specs[0].Env)
	}
}
