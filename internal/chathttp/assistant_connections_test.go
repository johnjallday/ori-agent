package chathttp

import (
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// allowSlowFixtureStart lifts the turn's budget for a test whose connection is
// a real node process. A loaded CI runner can take longer than three seconds
// to start one, which made the test fail with the connection reported as
// unavailable. No test in this package runs in parallel.
func allowSlowFixtureStart(t *testing.T) {
	t.Helper()
	budget := hqInventoryBudget
	hqInventoryBudget = time.Minute
	t.Cleanup(func() { hqInventoryBudget = budget })
}

func TestHQInventoryUsesOnlyGrantedConnectionsAndLiveChatPolicy(t *testing.T) {
	allowSlowFixtureStart(t)
	f, reg, log := setupCardFixture(t, "claude")
	if err := f.h.workspaceStore.Update(f.ws, func(ws *workspace.Workspace) error {
		for _, b := range []workspace.MCPBinding{{ID: "a", ServerName: "notebook", Alias: "Notebook", Enabled: true, DeleteToolMode: workspace.DeleteToolsOptIn}, {ID: "fs", ServerName: "filesystem", Alias: workspace.WorkspaceFilesBindingAlias, Enabled: true}, {ID: "private", ServerName: "other", ExplicitAccess: true, Enabled: true}, {ID: "unreachable", ServerName: "not-configured", Alias: "Absent Notebook", Enabled: true}} {
			if err := ws.UpsertMCPBinding(b); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if f.h.HasHQConnections(f.ws, "absent") || !f.h.HasHQConnections(f.ws, "cli-agent") || len(reg.ListServers()) != 1 {
		t.Fatal("route probe changed runtime or granted an absent hire access")
	}
	inv := f.h.HQInventory(t.Context(), f.ws, "cli-agent")
	if !slices.Equal(inv.Servers, []string{"Notebook"}) || !slices.Equal(inv.Unavailable, []string{"Absent Notebook"}) || len(inv.Off) != 1 || inv.Off[0].Tool != "delete_demo" {
		t.Fatalf("inventory: %+v", inv)
	}
	reads := 0
	for _, tool := range inv.Tools {
		call, err := tool.Prepare(t.Context(), "{}")
		if err != nil {
			t.Fatal(err)
		}
		if call.Tool == "read_demo" {
			if call.Read == nil {
				t.Fatal("read gated")
			}
			if _, err = call.Read(t.Context()); err != nil {
				t.Fatal(err)
			}
			reads++
		} else if call.Read != nil {
			t.Fatal("write could run directly")
		}
	}
	data, err := os.ReadFile(log)
	if reads != 1 || err != nil || string(data) != "read_demo\n" {
		t.Fatalf("log %q %v", data, err)
	}
	if err := f.h.workspaceStore.Update(f.ws, func(ws *workspace.Workspace) error {
		b, _ := ws.GetMCPBinding("a")
		b.Enabled = false
		return ws.UpsertMCPBinding(*b)
	}); err != nil {
		t.Fatal(err)
	}
	for _, tool := range inv.Tools {
		if _, err := tool.Prepare(t.Context(), "{}"); err == nil {
			t.Fatal("removed grant still worked")
		}
		if !strings.HasPrefix(tool.Definition.Name, "hq_server_") {
			t.Fatal("not namespaced")
		}
	}
}
