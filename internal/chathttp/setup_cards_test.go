package chathttp

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/mcp"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func setupCardFixture(t *testing.T, provider string, calls ...llm.ToolCall) (*cardFixture, *mcp.Registry, string) {
	t.Helper()
	f := newCardFixture(t, provider, calls...)
	dir := t.TempDir()
	cfg := mcp.NewConfigManager(dir)
	reg := mcp.NewRegistry()
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("requires Node for harmless MCP fixture")
	}
	script, err := filepath.Abs("../../tests/fixtures/chat-setup-plugin/notebook.cjs")
	if err != nil {
		t.Fatal(err)
	}
	log := filepath.Join(dir, "calls")
	c := mcp.ServerConfig{Name: "notebook", Command: node, Args: []string{script}, Env: map[string]string{"ORI_FIXTURE_CALL_LOG": log}}
	if err := cfg.AddServer(c); err != nil {
		t.Fatal(err)
	}
	if err := reg.AddServer(c); err != nil {
		t.Fatal(err)
	}
	st := f.h.workspaceStore
	if err := st.Save(&workspace.Workspace{ID: f.ws, Name: "Example", AgentInstances: []workspace.AgentInstance{{ID: "ava", Name: "cli-agent"}, {ID: "ben", Name: "Ben"}}}); err != nil {
		t.Fatal(err)
	}
	f.h.SetRuntimeResolver(workspace.NewAgentRuntimeResolver(f.h.store, st, reg, cfg))
	f.h.SetMCPConfigManager(cfg)
	f.h.SetMCPRegistry(reg)
	t.Cleanup(func() {
		for _, s := range reg.ListServers() {
			if err := reg.RemoveServer(s.Name); err != nil {
				t.Error(err)
			}
		}
	})
	return f, reg, log
}

func TestConnectCardChecksThenRefreshesBrokerTools(t *testing.T) {
	for _, provider := range []string{"claude", "codex", "claude_code"} {
		t.Run(provider, func(t *testing.T) {
			f, _, log := setupCardFixture(t, provider, notebookCall(1, "workspace_manage_mcp", `{"action":"attach","server_name":"notebook"}`))
			f.provider.responses = append(f.provider.responses[:1], llm.ChatResponse{ToolCalls: []llm.ToolCall{notebookCall(2, "read_demo", "{}")}}, llm.ChatResponse{Content: "Finished."})
			reply := f.ask(t)
			if reply.Card == nil || reply.Card.Calls[0].Setup == nil {
				t.Fatalf("expected connect card: %+v", reply)
			}
			id := reply.Card.ID
			ws, _ := f.h.workspaceStore.Get(f.ws)
			if len(ws.GetMCPBindings()) != 0 {
				t.Fatal("connected before press")
			}
			if reply = f.answer(t, id, "confirm"); reply.Response != "Finished." {
				t.Fatalf("follow-up: %+v", reply)
			}
			if len(f.provider.requests) != 3 || !requestHasTool(f.provider.requests[1], "read_demo") || requestHasTool(f.provider.requests[1], "delete_demo") {
				t.Fatal("follow-up schemas do not reflect connection")
			}
			if reply = f.answer(t, id, "confirm"); reply.Card == nil || reply.Card.State != "Ran" {
				t.Fatal(reply)
			}
			data, err := os.ReadFile(log)
			if err != nil || string(data) != "read_demo\n" {
				t.Fatalf("calls: %q, %v", data, err)
			}
		})
	}
}

func TestTypedConnectDeclineAndFailedStartLeaveNoBinding(t *testing.T) {
	f, reg, _ := setupCardFixture(t, "codex")
	const question = `/tool workspace_manage_mcp {"action":"attach","server_name":"notebook"}`
	send := func() cardReply {
		out, _ := f.post(t, "/api/chat", f.sid, map[string]any{"question": question, "agent_name": "cli-agent", "route_context": map[string]string{"workspace_id": f.ws, "surface": "workspace_chat"}})
		return out
	}
	card := send().Card
	if card == nil {
		t.Fatal("typed attach did not wait")
	}
	f.answer(t, card.ID, "decline")
	cm := f.h.mcpConfigManager.(*mcp.ConfigManager)
	cfg, _ := cm.GetServer("notebook")
	cfg.Command = "ori-missing-fixture-command"
	if err := cm.UpdateServer(*cfg); err != nil {
		t.Fatal(err)
	}
	card = send().Card
	if card == nil {
		t.Fatal("no second card")
	}
	out := f.answer(t, card.ID, "confirm")
	if !strings.Contains(out.Response, "Plugins page") {
		t.Fatal(out)
	}
	ws, _ := f.h.workspaceStore.Get(f.ws)
	if len(ws.GetMCPBindings()) != 0 || len(ws.ListAgentMCPAccess()) != 0 || len(reg.ListServers()) != 1 {
		t.Fatal("failed setup leaked runtime, binding or access")
	}
}
