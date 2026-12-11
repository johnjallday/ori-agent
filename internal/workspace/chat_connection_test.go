package workspace

import (
	"slices"
	"testing"
)

func TestChatConnectionNeedsExplicitAccessEvenBeforeMigration(t *testing.T) {
	ws, _ := newLegacyBridgeWorkspace(t)
	b := MCPBinding{ID: "mb-chat", ServerName: "chat", Enabled: true, ExplicitAccess: true}
	if err := ws.UpsertMCPBinding(b); err != nil {
		t.Fatal(err)
	}
	r := &AgentRuntimeResolver{}
	canUse := func(i *AgentInstance) bool {
		allowed, _ := r.resolveWorkspaceBindings(ws, i)
		return slices.ContainsFunc(allowed, func(c MCPBinding) bool { return c.ID == b.ID })
	}
	a, other := &ws.AgentInstances[0], &ws.AgentInstances[1]
	if canUse(a) || canUse(other) || canUse(nil) {
		t.Fatal("ungranted connection inherited")
	}
	if err := ws.GrantChatConnections(a.ID, []string{b.ID}); err != nil {
		t.Fatal(err)
	}
	if !canUse(a) || canUse(other) || canUse(nil) {
		t.Fatal("grant was not exclusive to the chatting agent")
	}
}

func TestChatConnectionForksSharedToolboxWithoutWideningOldRefs(t *testing.T) {
	ws, def := newLegacyBridgeWorkspace(t)
	for _, a := range ws.AgentInstances {
		if _, err := ws.SetToolboxAssignment(AgentToolboxAssignment{AgentInstanceID: a.ID, ToolboxID: def.ID}); err != nil {
			t.Fatal(err)
		}
	}
	if err := ws.GrantChatConnections("inst-1", []string{"mb-2"}); err != nil {
		t.Fatal(err)
	}
	_, a, _, err := ws.ResolveAssignedToolbox("inst-1")
	if err != nil {
		t.Fatal(err)
	}
	_, b, _, err := ws.ResolveAssignedToolbox("inst-2")
	if err != nil {
		t.Fatal(err)
	}
	if len(a.MCPBindings) != 2 || len(b.MCPBindings) != 1 || !slices.Equal(a.MCPBindings[0].AllowedTools, b.MCPBindings[0].AllowedTools) {
		t.Fatalf("unexpected refs: %+v / %+v", a, b)
	}
}
