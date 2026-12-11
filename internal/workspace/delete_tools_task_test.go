package workspace

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/mcp"
)

func TestUnattendedRunsCannotOfferOrDispatchOffTool(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("requires python3")
	}
	log := filepath.Join(t.TempDir(), "calls")
	st := NewInMemoryStore()
	ws := &Workspace{ID: "w", MCPBindings: []MCPBinding{{ID: "b", ServerName: "notes", Enabled: true, DeleteToolMode: DeleteToolsOptIn}}}
	if err := st.Save(ws); err != nil {
		t.Fatal(err)
	}
	reg := mcp.NewRegistry()
	name := RuntimeMCPServerName("w", "notes", "b")
	if err := reg.AddServer(mcp.ServerConfig{Name: name, Command: python, Args: []string{"../mcp/testdata/deletepolicy/notebook.py", log}, DeletePolicySource: bindingPolicySource{st, "w", "b", "notes"}}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reg.StopServer(name) })
	ag := nativeMCPAgent(false)
	ag.MCPServers = []string{name}
	h := &LLMTaskHandler{workspaceStore: st, mcpRegistry: reg}
	for label, task := range map[string]Task{"ticket": {}, "scheduled": {ScheduleEnabled: true}, "handed-off": {AssignmentMode: TaskAssignmentModeDynamicDelegation}, "goal": {Context: map[string]any{MissionTaskContextOriginKey: MissionTaskContextOriginValue}}} {
		t.Run(label, func(t *testing.T) {
			task.WorkspaceID = "w"
			tools := h.convertAgentToolsToLLMTools(ag, task)
			if len(tools) != 2 {
				t.Fatal(tools)
			}
			for _, tool := range tools {
				if tool.Name != "write_item" && tool.Name != "list_deleted_items" {
					t.Fatal(tool.Name)
				}
			}
			if r := h.executeToolCall(t.Context(), ag, "runner", task, llm.ToolCall{Name: "delete_item", Arguments: "{}"}); r.Error == nil {
				t.Fatal(r)
			}
		})
	}
	if _, err := os.Stat(log); !os.IsNotExist(err) {
		t.Fatal("unexpected call log", err)
	}
}

func TestProtectedConnectionNotHandedToNativeCLIEvenWithBothOptIns(t *testing.T) {
	store := NewInMemoryStore()
	ws := &Workspace{ID: "w", AllowNativeMCPCLI: true, MCPBindings: []MCPBinding{{ID: "b", ServerName: "notes", Enabled: true, DeleteToolMode: DeleteToolsOptIn}}}
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	name := RuntimeMCPServerName("w", "notes", "b")
	reg := &stubNativeRegistry{servers: []mcp.ServerConfig{{Name: name, Command: "notes", DeletePolicySource: bindingPolicySource{store, "w", "b", "notes"}}, {Name: "other", Command: "other"}}}
	h := &LLMTaskHandler{workspaceStore: store, mcpRegistry: reg}
	ag := nativeMCPAgent(true)
	ag.MCPServers = []string{name, "other"}
	provider := &fakeNativeProvider{caps: llm.ProviderCapabilities{SupportsNativeMCP: true}}
	_, err := h.executeTaskConversation(t.Context(), provider, "codex", "model", 0, ag, "test", Task{WorkspaceID: "w"}, "", []llm.Message{llm.NewUserMessage("x")}, nil)
	if err != nil || !provider.called || len(provider.gotReq.MCPServers) != 1 || provider.gotReq.MCPServers[0].Name != "other" {
		t.Fatal(err, provider.gotReq.MCPServers)
	}
}
