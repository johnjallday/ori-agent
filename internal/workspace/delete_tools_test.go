package workspace

import (
	"encoding/json"
	"slices"
	"testing"
)

func TestSwitchChangesOnlyCurrentConnectionAndNamesMissingToolboxes(t *testing.T) {
	ws := &Workspace{Description: "other tab's edit", MCPBindings: []MCPBinding{{ID: "a", ServerName: "notes", Enabled: true, DeleteToolMode: DeleteToolsOptIn}, {ID: "b", ServerName: "notes", Enabled: true, DeleteToolMode: DeleteToolsOptIn}}, AgentInstances: []AgentInstance{{ID: "ava", Name: "Ava"}}, ToolboxAssignments: []AgentToolboxAssignment{{AgentInstanceID: "ava", ToolboxID: "custom", ToolboxVersion: 1}}, Toolboxes: []ToolboxDefinition{{ID: "custom", Name: "Custom", Version: 1, MCPBindings: []ToolboxMCPRef{{BindingID: "a", AllowedTools: []string{}}}}, {ID: "other", Name: "Other", Version: 1, MCPBindings: []ToolboxMCPRef{{BindingID: "b"}}}, {ID: "inherit", Name: "Inherited", Version: 1, MCPBindings: []ToolboxMCPRef{{BindingID: "a", InheritsBindingTools: true}}}}}
	a, _ := ws.GetMCPBinding("a")
	if err := ws.setDeleteTool(*a, "delete_item", true); err != nil {
		t.Fatal(err)
	}
	if err := ws.setDeleteTool(*a, "delete_item", false); err == nil {
		t.Fatal("stale update succeeded")
	}
	if missing := deleteToolMissingFrom(ws, "a", "delete_item"); !slices.Equal(missing, []string{"Custom (Ava)"}) {
		t.Fatal(missing)
	}
	b, _ := ws.GetMCPBinding("b")
	a, _ = ws.GetMCPBinding("a")
	if len(b.EnabledDeleteTools) != 0 || !slices.Equal(a.EnabledDeleteTools, []string{"delete_item"}) || ws.Description != "other tab's edit" {
		t.Fatal(a, b)
	}
}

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
func TestAdoptingLegacyPolicyDoesNotRewriteToolboxOrRevokeALaterChoice(t *testing.T) {
	ws := &Workspace{MCPBindings: []MCPBinding{{ID: "b", ServerName: "notes", Enabled: true}}, Toolboxes: []ToolboxDefinition{{ID: "box", MCPBindings: []ToolboxMCPRef{{BindingID: "b", AllowedTools: []string{"delete_item"}}}}}}
	old, _ := ws.GetMCPBinding("b")
	if err := ws.setDeleteTool(*old, "", false); err != nil {
		t.Fatal(err)
	}
	b, _ := ws.GetMCPBinding("b")
	if b.DeleteToolMode != DeleteToolsOptIn || len(b.EnabledDeleteTools) != 0 {
		t.Fatal(b)
	}
	if err := ws.setDeleteTool(*b, "delete_item", true); err != nil {
		t.Fatal(err)
	}
	if err := ws.setDeleteTool(*old, "", false); err == nil {
		t.Fatal("stale adoption replayed")
	}
	if !slices.Equal(ws.Toolboxes[0].MCPBindings[0].AllowedTools, []string{"delete_item"}) {
		t.Fatal("recipe changed")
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
