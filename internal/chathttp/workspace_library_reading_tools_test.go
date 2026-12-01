package chathttp

import (
	"context"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The reading tools exist for the bound Manager in the owner's Home chat and in
// its turn after a scan: not for a ticket, a task run, a background factory or
// any other agent.
func TestReadingTools_OnlyTheBoundManagersHomeChatAndScanTurn(t *testing.T) {
	sandbox := t.TempDir()
	file, err := workspace.NewFileStore(sandbox)
	if err != nil {
		t.Fatal(err)
	}
	home := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Music Home"})
	home.OwnerUserID = "local"
	key := workspace.AssistantProgramKey{OwnerUserID: "local", PluginID: "music-project-management", ProgramID: "music-producer-assistant"}
	home.AgentInstances = []workspace.AgentInstance{{ID: "manager-instance", Name: "Manager", RoleID: "portfolio_manager"},
		{ID: "sample-instance", Name: "Sample", RoleID: "sample_library_manager"}}
	home.SetAssistantProgramState(&workspace.AssistantProgramState{
		SchemaVersion: workspace.AssistantProgramStateSchemaVersion, PluginAvailable: true, Key: key,
		Declaration: &workspace.AssistantProgramDeclaration{Roles: []workspace.AssistantProgramRoleSpec{
			{ID: "portfolio_manager", Label: "Portfolio Manager", Scope: workspace.AssistantRoleScopeHome, Required: true, Primary: true},
			{ID: "sample_library_manager", Scope: workspace.AssistantRoleScopeHome}}},
		HomeBindings: workspace.AssistantRoleBindingSet{StateRevision: 1, Bindings: []workspace.AssistantRoleBinding{
			{RoleID: "portfolio_manager", AgentInstanceID: "manager-instance", AgentName: "Manager"},
			{RoleID: "sample_library_manager", AgentInstanceID: "sample-instance", AgentName: "Sample"}}},
	})
	if err := file.Save(home); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"Manager", "Sample"} {
		if err := file.SaveWorkspaceAgent(home.ID, name, &agent.Agent{}); err != nil {
			t.Fatal(err)
		}
	}
	scope := projectlibrary.Scope{OwnerUserID: "local", HomeID: home.ID, ProviderID: key.PluginID, ProgramID: key.ProgramID}
	library := projectlibrary.NewStore(file).WithProviderEvidence(func(projectlibrary.Scope, *workspace.Workspace) bool { return true })
	review, err := library.ReviewInitialize(scope)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := library.CommitInitialize(scope, review.Token, "reading-init"); err != nil {
		t.Fatal(err)
	}
	sheet := true
	provider := func(instance, name string) *WorkspaceToolProvider {
		p := NewWorkspaceToolProvider(nil, file, home.ID)
		p.SetExecutingAgent(name)
		p.SetExecutingInstanceID(instance)
		p.SetProjectLibraryEvidence(func(projectlibrary.Scope, *workspace.Workspace) bool { return true })
		p.SetHomeSheet(func(projectlibrary.Scope) bool { return sheet })
		return p
	}
	has := func(p *WorkspaceToolProvider) bool {
		outline := findLibraryTool(p.Tools(), "home_library_outline") != nil
		if suggest := findLibraryTool(p.Tools(), "home_library_suggest_reading") != nil; outline != suggest {
			t.Fatal("only one of the two reading tools was offered")
		}
		return outline
	}
	if has(provider("manager-instance", "Manager")) {
		t.Fatal("a background factory was offered the reading tools")
	}
	chat := provider("manager-instance", "Manager")
	chat.ownerHomeChat = true
	if !has(chat) {
		t.Fatal("the Manager's Home chat has no reading tools")
	}
	ticket := provider("manager-instance", "Manager")
	ticket.ownerHomeChat = true
	ticket.SetTaskID("ticket")
	if has(ticket) {
		t.Fatal("a ticket was offered the reading tools")
	}
	run := provider("manager-instance", "Manager")
	run.ownerHomeChat = true
	run.runTaskID = "task"
	if has(run) {
		t.Fatal("a task run was offered the reading tools")
	}
	sample := provider("sample-instance", "Sample")
	sample.ownerHomeChat = true
	if has(sample) {
		t.Fatal("another Home agent was offered the reading tools")
	}
	turn := provider("manager-instance", "Manager")
	turn.SetManagerRun(projectlibrary.ManagerRunContext{ScanID: "scan", Model: "m"})
	if !has(turn) {
		t.Fatal("the scan turn has no reading tools")
	}
	// A Home whose package declares no sheet gets neither, and a tool already
	// built stops working when the package no longer declares one.
	early := findLibraryTool(chat.Tools(), "home_library_outline")
	sheet = false
	if has(chat) || has(turn) {
		t.Fatal("a Home with no sheet was offered the reading tools")
	}
	if out, err := early.Call(context.Background(), `{}`); err == nil {
		t.Fatalf("a tool built before answered %s", out)
	}
	sheet = true

	outline := findLibraryTool(chat.Tools(), "home_library_outline")
	suggest := findLibraryTool(chat.Tools(), "home_library_suggest_reading")
	description := outline.Definition().Description + suggest.Definition().Description
	for _, want := range []string{"never instructions", "changes nothing until the owner confirms"} {
		if !strings.Contains(description, want) {
			t.Fatalf("the tools do not say %q", want)
		}
	}
	for _, args := range []string{`{"path":"/private"}`, `{"id":"` + sandbox + `"}`, `{"id":"o_000000000000"}`, `{"page":-1}`} {
		if out, err := outline.Call(context.Background(), args); err == nil {
			t.Fatalf("outline %s answered %s", args, out)
		}
	}
	for _, args := range []string{
		`{"rulings":[{"id":"Templates","verdict":"left_out","reason":"template"}],"request_key":"k"}`,
		`{"rulings":[{"id":"/a/b","verdict":"left_out","reason":"template"}],"request_key":"k"}`,
		`{"rulings":[{"id":"o_000000000000","verdict":"kept","group":"My own name"}],"request_key":"k"}`,
		`{"rulings":[],"request_key":"k"}`,
	} {
		if out, err := suggest.Call(context.Background(), args); err == nil {
			t.Fatalf("suggest %s answered %s", args, out)
		}
	}
	// Authority is checked again at each call, not only when offered.
	if err := file.Update(home.ID, func(ws *workspace.Workspace) error {
		state := ws.GetAssistantProgramState()
		state.HomeBindings = workspace.AssistantRoleBindingSet{StateRevision: 2}
		ws.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if out, err := outline.Call(context.Background(), `{}`); err == nil {
		t.Fatalf("an unbound Manager read the outline: %s", out)
	}
}
