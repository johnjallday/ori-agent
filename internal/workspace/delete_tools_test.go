package workspace

import (
	"encoding/json"
	"slices"
	"testing"
)

func TestNewConnectionCannotSupplyDeleteGrants(t *testing.T) {
	ws := &Workspace{MCPBindings: []MCPBinding{{ID: "old", ServerName: "notes"}}}
	b := MCPBinding{ID: "new", ServerName: "notes", DeleteToolMode: DeleteToolsProvisioned, EnabledDeleteTools: []string{"delete_item"}}
	if err := ws.UpsertMCPBinding(b); err != nil {
		t.Fatal(err)
	}
	got, _ := ws.GetMCPBinding("new")
	if got.DeleteToolMode != DeleteToolsOptIn || got.EnabledDeleteTools != nil {
		t.Fatal(got)
	}
	b.ID = "system"
	if err := ws.UpsertProvisionedMCPBinding(b); err != nil {
		t.Fatal(err)
	}
	got, _ = ws.GetMCPBinding(b.ID)
	if got.deleteToolCandidate() {
		t.Fatal(got)
	}
	b.ID = "old"
	if err := ws.UpsertMCPBinding(b); err != nil {
		t.Fatal(err)
	}
	got, _ = ws.GetMCPBinding(b.ID)
	if got.DeleteToolMode != "" || got.EnabledDeleteTools != nil {
		t.Fatal(got)
	}
	ResetImportedDeleteTools(ws)
	for _, b := range ws.GetMCPBindings() {
		if b.DeleteToolMode != DeleteToolsOptIn || len(b.EnabledDeleteTools) != 0 {
			t.Fatal(b)
		}
	}
}
func TestDeleteChoicesRoundTripLocallyNotThroughPortableProjection(t *testing.T) {
	ws := &Workspace{MCPBindings: []MCPBinding{{ID: "notes", ServerName: "notes", DeleteToolMode: DeleteToolsOptIn, EnabledDeleteTools: []string{"delete_item"}}}}
	p, data, err := splitWorkspaceLocalConfig(ws)
	if err != nil {
		t.Fatal(err)
	}
	if p.MCPBindings[0].DeleteToolMode != DeleteToolsOptIn || len(p.MCPBindings[0].EnabledDeleteTools) != 0 {
		t.Fatal(p.MCPBindings[0])
	}
	if err := applyBindingsLocalConfig(p, data); err != nil || !slices.Equal(p.MCPBindings[0].EnabledDeleteTools, ws.MCPBindings[0].EnabledDeleteTools) {
		t.Fatal(err, p.MCPBindings[0])
	}
	var local localBindingsConfig
	if err := json.Unmarshal(data, &local); err != nil {
		t.Fatal(err)
	}
	v := local.MCP["notes"]
	v.DeleteToolMode = ""
	local.MCP["notes"] = v
	data, err = json.Marshal(local)
	if err != nil {
		t.Fatal(err)
	}
	if err := applyBindingsLocalConfig(p, data); err == nil {
		t.Fatal("missing mode did not fail closed")
	}
}
