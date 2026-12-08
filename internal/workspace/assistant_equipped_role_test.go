package workspace

import (
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/mcp"
)

// equippedBase is a Base whose own manager holds the lead on top of its own
// definition, as EquipHomeRole leaves it.
func equippedBase() *Workspace {
	ws := &Workspace{ID: "base-1", Name: "Music Production", AgentInstances: []AgentInstance{
		{ID: "mgr", Name: "Music Production Manager", NodeID: "manager-node", RoleID: "portfolio_manager", Role: "Music Portfolio Manager", RoleSource: RoleSourceCreated, EntryPoint: true},
		{ID: "helper", Name: "Helper", NodeID: "helper-node"},
	}}
	ws.SetAssistantProgramState(&AssistantProgramState{
		SchemaVersion: AssistantProgramStateSchemaVersion,
		Declaration: &AssistantProgramDeclaration{Roles: []AssistantProgramRoleSpec{
			{ID: "portfolio_manager", Label: "Music Portfolio Manager", Scope: AssistantRoleScopeHome, Primary: true, Required: true,
				SystemPrompt: "You are the user's named Music Portfolio Manager.", Skills: []string{"music-project-management"}},
		}},
		HomeProvider: &AssistantProgramHomeOwner{PluginID: "music-project-management", ProgramID: "music-production"},
		HomeBindings: AssistantRoleBindingSet{StateRevision: 1, Bindings: []AssistantRoleBinding{{RoleID: "portfolio_manager", AgentInstanceID: "mgr", AgentName: "Music Production Manager"}}},
		HomeEquipped: []AssistantEquippedRole{{RoleID: "portfolio_manager", AgentInstanceID: "mgr", AgentName: "Music Production Manager", Before: AssistantEquippedSeat{RoleID: "manager", Role: "Manager"}}},
	})
	return ws
}

func TestEquippedHomeRole_OnlyWhenEveryRecordAgrees(t *testing.T) {
	if role, ok := EquippedHomeRole(equippedBase(), "music production manager"); !ok || role.ID != "portfolio_manager" || !strings.Contains(role.SystemPrompt, "Music Portfolio Manager") {
		t.Fatalf("the equipped manager = %+v %v", role, ok)
	}
	if _, ok := EquippedHomeRole(equippedBase(), "Helper"); ok {
		t.Fatal("another agent on the Base got the role")
	}
	for name, spoil := range map[string]func(*Workspace){
		"no equip record (a hired lead)": func(ws *Workspace) {
			s := ws.GetAssistantProgramState()
			s.HomeEquipped = nil
			ws.SetAssistantProgramState(s)
		},
		"binding to another seat": func(ws *Workspace) {
			s := ws.GetAssistantProgramState()
			s.HomeBindings.Bindings[0].AgentInstanceID = "helper"
			ws.SetAssistantProgramState(s)
		},
		"no binding (cleared)": func(ws *Workspace) {
			s := ws.GetAssistantProgramState()
			s.HomeBindings.Bindings = nil
			ws.SetAssistantProgramState(s)
		},
		"seat holds another role": func(ws *Workspace) { ws.AgentInstances[0].RoleID = "manager" },
		"role gone from the declaration": func(ws *Workspace) {
			s := ws.GetAssistantProgramState()
			s.Declaration.Roles = nil
			ws.SetAssistantProgramState(s)
		},
		"record for a renamed agent": func(ws *Workspace) {
			s := ws.GetAssistantProgramState()
			s.HomeEquipped[0].AgentName = "Someone Else"
			ws.SetAssistantProgramState(s)
		},
		"not a Base": func(ws *Workspace) { ws.SetAssistantProgramState(nil) },
	} {
		ws := equippedBase()
		spoil(ws)
		if _, ok := EquippedHomeRole(ws, "Music Production Manager"); ok {
			t.Errorf("%s: a stale or partial record lent the role", name)
		}
	}
}

func TestRenderEquippedRoleGuidance_AddsTheRoleAfterTheAgentsOwn(t *testing.T) {
	role, _ := EquippedHomeRole(equippedBase(), "Music Production Manager")
	got := RenderEquippedRoleGuidance(role)
	for _, want := range []string{"# Your role in this Base", "the role Music Portfolio Manager", "Your own instructions above still apply",
		"not in other workspaces", "You are the user's named Music Portfolio Manager."} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in %q", want, got)
		}
	}
	if RenderEquippedRoleGuidance(AssistantProgramRoleSpec{}) != "" {
		t.Fatal("an empty role must add nothing")
	}
}

func TestMergeRoleSkills_AppendsAfterTheSeatsOwn(t *testing.T) {
	own := []ResolvedSkill{{Name: "Notes"}, {Name: "music-project-management", Prompt: "own copy"}}
	role := []ResolvedSkill{{Name: "music-project-management", Prompt: "plugin"}, {Name: "Calendar"}}
	got := MergeRoleSkills(own, role)
	if len(got) != 3 || got[0].Name != "Notes" || got[1].Prompt != "own copy" || got[2].Name != "Calendar" {
		t.Fatalf("merged = %+v", got)
	}
	if got := MergeRoleSkills(nil, role); len(got) != 2 {
		t.Fatalf("no own skills: %+v", got)
	}
	if got := MergeRoleSkills(own, nil); len(got) != 2 {
		t.Fatalf("no role skills: %+v", got)
	}
}

type pluginSkillStub struct {
	stubSkillResolver
	plugin map[string]ResolvedSkill
}

func (s *pluginSkillStub) ResolvePluginSkillsByNames(names []string) ([]ResolvedSkill, []string, error) {
	var out []ResolvedSkill
	var missing []string
	for _, name := range names {
		if skill, ok := s.plugin[name]; ok {
			out = append(out, skill)
		} else {
			missing = append(missing, name)
		}
	}
	return out, missing, nil
}

// The role's skill reaches the equipped seat only, in its Base only, and only
// from the plugin: a same-named workspace or repository skill never stands in.
func TestResolver_EquippedSeatGetsTheRoleSkillFromThePluginOnly(t *testing.T) {
	ws := equippedBase()
	agents := &resolverAgentStoreStub{agents: map[string]*agent.Agent{"Music Production Manager": {}, "Helper": {}}}
	shadow := stubSkillResolver{skills: map[string]ResolvedSkill{"music-project-management": {Name: "music-project-management", Prompt: "a look-alike"}}}
	newResolver := func(skills SkillResolver) *AgentRuntimeResolver {
		r := NewAgentRuntimeResolver(agents, newTestWorkspaceStore(t, ws), &runtimeRegistryStub{}, &templateLookupStub{servers: map[string]mcp.ServerConfig{}})
		r.SetSkillResolver(skills)
		return r
	}

	withPlugin := newResolver(&pluginSkillStub{stubSkillResolver: shadow, plugin: map[string]ResolvedSkill{
		"music-project-management": {Name: "music-project-management", Prompt: "the plugin's skill"},
	}})
	got, err := withPlugin.ResolveAgentForWorkspace("Music Production Manager", ws.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(got.RoleSkills) != 1 || got.RoleSkills[0].Prompt != "the plugin's skill" || !got.RoleSkills[0].Enabled {
		t.Fatalf("role skills = %+v", got.RoleSkills)
	}
	if helper, _ := withPlugin.ResolveAgentForWorkspace("Helper", ws.ID, ""); len(helper.RoleSkills) != 0 {
		t.Fatalf("another agent on the Base got the role's skill: %+v", helper.RoleSkills)
	}
	if elsewhere, _ := withPlugin.ResolveAgentForWorkspace("Music Production Manager", "", ""); len(elsewhere.RoleSkills) != 0 {
		t.Fatalf("the skill followed the manager outside its Base: %+v", elsewhere.RoleSkills)
	}

	noPlugin := newResolver(&shadow)
	if got, _ := noPlugin.ResolveAgentForWorkspace("Music Production Manager", ws.ID, ""); len(got.RoleSkills) != 0 {
		t.Fatalf("a look-alike stood in for the plugin's skill: %+v", got.RoleSkills)
	}
}

// A manager that comes back from the Trash under another name is followed in
// the Base's role records too, so it returns as the lead.
func TestRenameAgentReferences_FollowsTheBasesRoleRecords(t *testing.T) {
	ws := equippedBase()
	s := ws.GetAssistantProgramState()
	s.PrimaryName = "Music Production Manager"
	s.StaffingReceipts = []AssistantStaffingReceipt{{RoleID: "portfolio_manager", AgentName: "Music Production Manager"}}
	ws.SetAssistantProgramState(s)
	RenameAgentReferences(ws, "Music Production Manager", "Music Production Manager 2")
	if _, ok := EquippedHomeRole(ws, "Music Production Manager 2"); !ok {
		t.Fatalf("the renamed manager lost the lead: %+v", ws.GetAssistantProgramState())
	}
	got := ws.GetAssistantProgramState()
	if got.PrimaryName != "Music Production Manager 2" || got.StaffingReceipts[0].AgentName != "Music Production Manager 2" {
		t.Fatalf("state = %+v", got)
	}
}
