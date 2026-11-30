package projectlibrary

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestRecentProjectsManagerOnlyGetsSeparatelySharedOrderedProjection(t *testing.T) {
	f := newRecentFixture(t, 6)
	w := f.s.roots.library.workspaces
	who := ManagerAuthority{HomeID: f.k.HomeID, AgentInstanceID: "m", AgentName: "Portfolio"}
	f.permission(t, "allow")
	f.result = []int{5, 4, 3, 2, 1, 0}
	owner := f.refresh(t)
	if owner.State != "matches" {
		t.Fatal(owner)
	}
	g := f.permission(t, "share").Epoch
	if _, err := f.s.ForManager(t.Context(), f.k.OwnerUserID, who, g); err == nil {
		t.Fatal("vacant role read the record")
	}
	err := w.Update(f.k.HomeID, func(home *workspace.Workspace) error {
		home.AgentInstances = []workspace.AgentInstance{{ID: "m", Name: "Portfolio", RoleID: "portfolio_manager"}}
		state := home.GetAssistantProgramState()
		home.AgentInstances = append(home.AgentInstances, workspace.AgentInstance{ID: "sample", Name: "Sample", RoleID: "sample_library_manager"})
		state.Declaration = &workspace.AssistantProgramDeclaration{Roles: []workspace.AssistantProgramRoleSpec{
			{ID: "portfolio_manager", Scope: workspace.AssistantRoleScopeHome, Required: true, Primary: true},
			{ID: "sample_library_manager", Scope: workspace.AssistantRoleScopeHome},
		}}
		state.HomeBindings = workspace.AssistantRoleBindingSet{StateRevision: 1, Bindings: []workspace.AssistantRoleBinding{
			{RoleID: "portfolio_manager", AgentInstanceID: "m", AgentName: "Portfolio"},
			{RoleID: "sample_library_manager", AgentInstanceID: "sample", AgentName: "Sample"},
		}}
		home.SetAssistantProgramState(state)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"Portfolio", "Sample"} {
		if err = w.SaveWorkspaceAgent(f.k.HomeID, name, &agent.Agent{}); err != nil {
			t.Fatal(err)
		}
	}
	denied := func(user string, a ManagerAuthority) {
		t.Helper()
		v, err := f.s.ForManager(t.Context(), user, a, g)
		if err == nil || len(v.Rows) > 0 {
			t.Fatal("unexpected grant", a, v)
		}
	}
	denied("other", who)
	denied(f.k.OwnerUserID, ManagerAuthority{HomeID: f.k.HomeID, AgentInstanceID: "sample", AgentName: "Sample"})
	for _, a := range []ManagerAuthority{{HomeID: "child", AgentInstanceID: "m", AgentName: "Portfolio"}, {HomeID: f.k.HomeID, AgentName: "Portfolio"}, {HomeID: f.k.HomeID, AgentInstanceID: "other", AgentName: "Portfolio"}, {HomeID: f.k.HomeID, AgentInstanceID: "m", AgentName: "Portfolio", Run: ManagerRunContext{ScanID: "scan"}}} {
		denied(f.k.OwnerUserID, a)
	}
	v, err := f.s.ForManager(t.Context(), f.k.OwnerUserID, who, g)
	if err != nil || len(v.Rows) != 5 || v.State != owner.State || v.Source != owner.Source || !v.More || !v.CheckedAt.Equal(*owner.CheckedAt) {
		t.Fatal(v, err)
	}
	for i, row := range v.Rows {
		if row.ID != owner.Rows[i].ID || row.Name != owner.Rows[i].Name {
			t.Fatal(row)
		}
	}
	data, _ := json.Marshal(v)
	for _, no := range []string{f.root, "Mix.rpp", "song-000", "owner note", "epoch", "workspace_id", "digest", "next_action", "project_app", "recent_panel_id", "reaper-service", "Y3T58622SG"} {
		if strings.Contains(string(data), no) {
			t.Fatal("projected private field", no)
		}
	}
	f.p.Reader = ""
	v, err = f.s.ForManager(t.Context(), f.k.OwnerUserID, who, g)
	if err != nil || v.State != "stale" || v.Reason != "provider_unavailable" || len(v.Rows) != 5 {
		t.Fatal(v, err)
	}
	for _, m := range []string{"", "other-install"} {
		f.p.Home = m
		denied(f.k.OwnerUserID, who)
	}
	f.p.Home = "music1"
	f.permission(t, "unshare")
	denied(f.k.OwnerUserID, who)
	f.p.Reader = "reader1"
	f.permission(t, "share")
	denied(f.k.OwnerUserID, who)
	f.permission(t, "forget")
	denied(f.k.OwnerUserID, who)
	if f.calls != 1 {
		t.Fatalf("chat or consent invoked reader: %d", f.calls)
	}
}
