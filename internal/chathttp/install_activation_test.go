package chathttp

import (
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/mcp"
	"github.com/johnjallday/ori-agent/internal/plugin"
)

func TestSecondPluginServerFailingUndoesFirstRuntimeAndLinks(t *testing.T) {
	f, reg, _ := setupCardFixture(t, "codex")
	cm := f.h.mcpConfigManager.(*mcp.ConfigManager)
	one, _ := cm.GetServer("notebook")
	two := mcp.ServerConfig{Name: "offline", Command: "ori-demo-nonexistent-command"}
	if err := cm.AddServer(two); err != nil {
		t.Fatal(err)
	}
	_, err := f.h.checkPluginConnections(t.Context(), f.h.runtimeResolver.(chatSetupRuntime), f.ws, "ava", plugin.InstalledPlugin{Name: "demo", Enabled: true, Skills: []string{"demo-skill"}, MCPServers: []string{one.Name, two.Name}}, []mcp.ServerConfig{*one, two})
	if err == nil || !strings.Contains(err.Error(), two.Name) {
		t.Fatal(err)
	}
	ws, _ := f.h.workspaceStore.Get(f.ws)
	if len(ws.GetMCPBindings()) != 0 || len(ws.GetSkillBindings()) != 0 || len(ws.ListAgentMCPAccess()) != 0 || len(reg.ListServers()) != 1 {
		t.Fatal("failed second probe published access or left a running workspace server")
	}
}
