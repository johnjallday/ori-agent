package chathttp

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type fakeHomeFiller struct {
	offered bool
	asks    []projectlibrary.FillAsk
	scopes  []projectlibrary.Scope
	answer  projectlibrary.FillRequest
	err     error
}

func (f *fakeHomeFiller) Offered(projectlibrary.Scope) bool { return f.offered }

func (f *fakeHomeFiller) Request(_ context.Context, scope projectlibrary.Scope, ask projectlibrary.FillAsk) (projectlibrary.FillRequest, error) {
	f.asks, f.scopes = append(f.asks, ask), append(f.scopes, scope)
	return f.answer, f.err
}

// The fill tool exists where the reading tools do, and only when something
// installed could fill the Home's sheet. It returns an ID, a state and a count.
func TestFillTool_OnlyTheBoundManagerAsksAndNothingComesBackButACount(t *testing.T) {
	file, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	home := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Home"})
	home.OwnerUserID = "local"
	key := workspace.AssistantProgramKey{OwnerUserID: "local", PluginID: "music-project-management", ProgramID: "music-producer-assistant"}
	home.AgentInstances = []workspace.AgentInstance{{ID: "manager-instance", Name: "Manager", RoleID: "portfolio_manager"}}
	home.SetAssistantProgramState(&workspace.AssistantProgramState{
		SchemaVersion: workspace.AssistantProgramStateSchemaVersion, PluginAvailable: true, Key: key,
		Declaration: &workspace.AssistantProgramDeclaration{Roles: []workspace.AssistantProgramRoleSpec{
			{ID: "portfolio_manager", Scope: workspace.AssistantRoleScopeHome, Required: true, Primary: true}}},
		HomeBindings: workspace.AssistantRoleBindingSet{StateRevision: 1, Bindings: []workspace.AssistantRoleBinding{
			{RoleID: "portfolio_manager", AgentInstanceID: "manager-instance", AgentName: "Manager"}}},
	})
	if err := file.Save(home); err != nil {
		t.Fatal(err)
	}
	if err := file.SaveWorkspaceAgent(home.ID, "Manager", &agent.Agent{}); err != nil {
		t.Fatal(err)
	}
	scope := projectlibrary.Scope{OwnerUserID: "local", HomeID: home.ID, ProviderID: key.PluginID, ProgramID: key.ProgramID}
	library := projectlibrary.NewStore(file).WithProviderEvidence(func(projectlibrary.Scope, *workspace.Workspace) bool { return true })
	review, err := library.ReviewInitialize(scope)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := library.CommitInitialize(scope, review.Token, "fill-init"); err != nil {
		t.Fatal(err)
	}
	filler, sheet := &fakeHomeFiller{offered: true, answer: projectlibrary.FillRequest{ID: "fill-1", State: projectlibrary.FillSubmitted, Rows: 7,
		Columns: []string{"a_column"}, FailedRows: []projectlibrary.FillFailure{{Row: "row-1", Reason: "failed"}}}}, true
	provider := func() *WorkspaceToolProvider {
		p := NewWorkspaceToolProvider(nil, file, home.ID)
		p.SetExecutingAgent("Manager")
		p.SetExecutingInstanceID("manager-instance")
		p.SetProjectLibraryEvidence(func(projectlibrary.Scope, *workspace.Workspace) bool { return true })
		p.SetHomeSheet(func(projectlibrary.Scope) bool { return sheet })
		p.SetHomeFiller(func() HomeFiller { return filler })
		return p
	}
	tool := func(p *WorkspaceToolProvider) bool {
		return findLibraryTool(p.Tools(), "home_library_fill_sheet") != nil
	}
	chat := provider()
	chat.ownerHomeChat = true
	if tool(provider()) || !tool(chat) {
		t.Fatal("the tool is not exactly the Manager's Home chat's")
	}
	ticket := provider()
	ticket.ownerHomeChat = true
	ticket.SetTaskID("ticket")
	filler.offered = false
	blocked := tool(chat)
	filler.offered = true
	sheet = false
	noSheet := tool(chat)
	sheet = true
	none := provider()
	none.ownerHomeChat = true
	none.SetHomeFiller(nil)
	if tool(ticket) || blocked || noSheet || tool(none) {
		t.Fatal("the tool was offered where it must not be")
	}

	fill := findLibraryTool(chat.Tools(), "home_library_fill_sheet")
	for _, want := range []string{"never a row, a path or a value", "never grants or widens"} {
		if !strings.Contains(fill.Definition().Description, want) {
			t.Fatalf("the tool does not say %q", want)
		}
	}
	for _, args := range []string{`{}`, `{"request_key":""}`, `{"request_key":"` + strings.Repeat("k", 101) + `"}`, `{"request_key":"k","path":"/private"}`,
		`{"request_key":"k","rows":"all"}`} {
		if out, err := fill.Call(context.Background(), args); err == nil {
			t.Fatalf("%s answered %s", args, out)
		}
	}
	if len(filler.asks) != 0 {
		t.Fatal("a refused call reached the runner")
	}
	out, err := fill.Call(context.Background(), `{"request_key":"k","columns":["a_column"],"rows":["row-1"]}`)
	if err != nil || out != `{"fill_id":"fill-1","reason":"","rows":7,"state":"submitted"}` {
		t.Fatalf("answer = %s %v", out, err)
	}
	want := projectlibrary.FillAsk{StartedBy: projectlibrary.FillByManager, StarterName: "Manager", RequestKey: "manager:k",
		Columns: []string{"a_column"}, Rows: []string{"row-1"}}
	if !reflect.DeepEqual(filler.asks[0], want) || filler.scopes[0] != scope {
		t.Fatalf("asked %+v in %+v", filler.asks[0], filler.scopes[0])
	}
	for _, failure := range []error{projectlibrary.ErrFillRefused, projectlibrary.ErrConflict, errors.New("other")} {
		filler.err = failure
		if out, err := fill.Call(context.Background(), `{"request_key":"k"}`); err == nil {
			t.Fatalf("%v answered %s", failure, out)
		}
	}
	filler.err = nil
	// Authority is checked at every call: a tool already built stops working.
	asked := len(filler.asks)
	sheet = false
	if _, err := fill.Call(context.Background(), `{"request_key":"k2"}`); err == nil || len(filler.asks) != asked {
		t.Fatalf("a Home with no sheet: %v", err)
	}
	sheet = true
	// Inside a turn after a scan it works only while that turn is running, and is
	// one request whatever its key.
	turn := provider()
	turn.SetManagerRun(projectlibrary.ManagerRunContext{ScanID: "scan", Model: "m", Brief: true})
	if tool(turn) {
		t.Fatal("a turn with no running receipt was offered the tool")
	}
	if _, err := turn.libraryFillSheetTool().Call(context.Background(), `{"request_key":"k3"}`); err == nil || len(filler.asks) != asked {
		t.Fatalf("a turn that is over: %v", err)
	}
	if err := file.Update(home.ID, func(ws *workspace.Workspace) error {
		state := ws.GetAssistantProgramState()
		state.HomeBindings = workspace.AssistantRoleBindingSet{StateRevision: 2}
		ws.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := fill.Call(context.Background(), `{"request_key":"k4"}`); err == nil || len(filler.asks) != asked {
		t.Fatalf("an unbound Manager: %v", err)
	}
}
