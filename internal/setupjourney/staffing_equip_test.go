package setupjourney

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	agentstore "github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const (
	equipManager  = "Music Production Manager"
	equipInstance = "manager-instance"
	equipOwnLine  = "Always answer in short sentences."
	equipRoleText = "You are the user's named Music Portfolio Manager."
)

type equipFixture struct {
	adapter    *AssistantStaffingAdapter
	workspaces workspace.Store
	profiles   agentstore.Store
	grants     *staffingGrantStub
	agentsDir  string
	homeID     string
}

// equipFixtureWith is a workspace set up as a Base in place, as the
// conversion leaves it: its own manager on the team as a plain member (role id
// "manager"), the Base's declaration pinned to a plugin, no role filled.
func equipFixtureWith(t *testing.T, withCopy bool) *equipFixture {
	t.Helper()
	dir := t.TempDir()
	profiles, err := agentstore.NewFileStore(filepath.Join(dir, "agents.json"), types.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	if err := profiles.CreateAgent(equipManager, &agentstore.CreateAgentConfig{
		Role: types.RoleOrchestrator, LLMProvider: "claude", Model: "claude-opus-5-5",
		SystemPrompt: "You are this workspace's manager.\n" + equipOwnLine,
	}); err != nil {
		t.Fatal(err)
	}
	workspaces := workspace.NewInMemoryStore()
	home := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Music Production"})
	home.OwnerUserID = "local"
	home.AgentInstances = []workspace.AgentInstance{{ID: equipInstance, Name: equipManager, InstanceNumber: 1, NodeID: "manager-node",
		Role: "Manager", RoleID: "manager", RoleSource: workspace.RoleSourceCreated, EntryPoint: true}}
	if err := home.SetEntryAgentName(equipManager); err != nil {
		t.Fatal(err)
	}
	home.SetAssistantProgramState(&workspace.AssistantProgramState{
		SchemaVersion: workspace.AssistantProgramStateSchemaVersion, StateRevision: 1,
		Key: workspace.AssistantProgramKey{OwnerUserID: "local", PluginID: "music-project-management", ProgramID: "music-production"},
		Declaration: &workspace.AssistantProgramDeclaration{
			SchemaVersion: workspace.AssistantProgramSchemaVersion, ID: "music-production", StationName: "Music Production Base",
			Roles: []workspace.AssistantProgramRoleSpec{
				{ID: "portfolio_manager", Label: "Music Portfolio Manager", Description: "Coordinates the portfolio.", Scope: workspace.AssistantRoleScopeHome,
					Required: true, Primary: true, Role: "orchestrator", SystemPrompt: equipRoleText, Skills: []string{"music-project-management"}},
				{ID: "sample_library_manager", Label: "Sample Library Manager", Scope: workspace.AssistantRoleScopeHome, Role: "specialist", SystemPrompt: "samples"},
			},
			Stages: []workspace.AssistantProgramStageSpec{{ID: "helper", Label: "Helper"}},
		},
		PluginAvailable: true,
		HomeProvider:    &workspace.AssistantProgramHomeOwner{PluginID: "music-project-management", ProgramID: "music-production", PluginVersion: "0.10.0", DeclarationDigest: "decl"},
	})
	if err := workspaces.Save(home); err != nil {
		t.Fatal(err)
	}
	if withCopy {
		copyAgent, _ := profiles.GetAgent(equipManager)
		local := *copyAgent
		local.Settings.SystemPrompt += "\nOnly in this workspace."
		if err := workspaces.SaveWorkspaceAgent(home.ID, equipManager, &local); err != nil {
			t.Fatal(err)
		}
	}
	grants := &staffingGrantStub{personal: map[string]bool{"music-project-management": true}, granted: map[string]map[string]bool{}}
	adapter := NewAssistantStaffingAdapter(workspaces, profiles, grants, nil, nil)
	return &equipFixture{adapter: adapter, workspaces: workspaces, profiles: profiles, grants: grants, agentsDir: filepath.Join(dir, "agents"), homeID: home.ID}
}

func (fx *equipFixture) equip(t *testing.T) error {
	t.Helper()
	return fx.adapter.EquipHomeRole(context.Background(), fx.homeID, RoleEquip{RoleID: "portfolio_manager", AgentName: equipManager, AgentInstanceID: equipInstance})
}

func (fx *equipFixture) home(t *testing.T) *workspace.Workspace {
	t.Helper()
	home, err := fx.workspaces.Get(fx.homeID)
	if err != nil {
		t.Fatal(err)
	}
	return home
}

func (fx *equipFixture) definitionBytes(t *testing.T) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(fx.agentsDir, equipManager, "agent_settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func (fx *equipFixture) copyPrompt(t *testing.T) string {
	t.Helper()
	local, found, err := fx.workspaces.GetWorkspaceAgent(fx.homeID, equipManager)
	if err != nil || !found {
		t.Fatalf("the Base's copy of the manager: found %v, %v", found, err)
	}
	return local.Settings.SystemPrompt
}

// The manager takes the lead on the seat it already has: same instance, name,
// node and provenance; the role's id, label and description on the seat; the
// binding pointing at it; nothing written into its definition or its copy;
// no skill granted to it.
func TestEquipHomeRole_ManagerLeadsOnItsOwnSeat(t *testing.T) {
	fx := equipFixtureWith(t, true)
	definition := fx.definitionBytes(t)
	if err := fx.equip(t); err != nil {
		t.Fatal(err)
	}
	home := fx.home(t)
	instances := home.GetAgentInstances()
	if len(instances) != 1 {
		t.Fatalf("one manager, not a second agent: %+v", instances)
	}
	seat := instances[0]
	if seat.ID != equipInstance || seat.Name != equipManager || seat.NodeID != "manager-node" || seat.RoleSource != workspace.RoleSourceCreated ||
		seat.RoleID != "portfolio_manager" || seat.Role != "Music Portfolio Manager" || seat.Description != "Coordinates the portfolio." || !seat.EntryPoint {
		t.Fatalf("seat = %+v", seat)
	}
	state := home.GetAssistantProgramState()
	if len(state.HomeBindings.Bindings) != 1 || state.HomeBindings.StateRevision != 1 ||
		state.HomeBindings.Bindings[0] != (workspace.AssistantRoleBinding{RoleID: "portfolio_manager", AgentInstanceID: equipInstance, AgentName: equipManager}) {
		t.Fatalf("bindings = %+v", state.HomeBindings)
	}
	record, ok := workspace.EquippedRecord(state, "portfolio_manager")
	if !ok || record.AgentInstanceID != equipInstance || record.Before != (workspace.AssistantEquippedSeat{RoleID: "manager", Role: "Manager"}) {
		t.Fatalf("equip record = %+v", state.HomeEquipped)
	}
	if state.PrimaryName != equipManager || home.EntryAgentName() != equipManager || !state.Hired {
		t.Fatalf("lead: primary %q entry %q hired %v", state.PrimaryName, home.EntryAgentName(), state.Hired)
	}
	if got := fx.definitionBytes(t); string(got) != string(definition) {
		t.Fatalf("the definition was rewritten:\n%s", got)
	}
	if prompt := fx.copyPrompt(t); !strings.Contains(prompt, equipOwnLine) || !strings.Contains(prompt, "Only in this workspace.") || strings.Contains(prompt, equipRoleText) {
		t.Fatalf("the Base's copy changed: %q", prompt)
	}
	if len(fx.grants.granted) != 0 || len(fx.grants.personalGrantCalls) != 0 {
		t.Fatalf("a skill was granted to the agent itself: %+v", fx.grants.granted)
	}
	role, ok := workspace.EquippedHomeRole(home, equipManager)
	if !ok || role.SystemPrompt != equipRoleText || len(role.Skills) != 1 {
		t.Fatalf("the role is not layered at run time: %+v %v", role, ok)
	}
	// Every existing reader sees the lead filled.
	owner, _, err := fx.adapter.workspaceRoleOwner(fx.homeID)
	if err != nil {
		t.Fatal(err)
	}
	projection, malformed := fx.adapter.currentScopeProjection(owner, workspace.AssistantRoleScopeHome, "")
	if malformed || !projection.RequiredComplete || !projection.Roles[0].Configured || projection.Roles[0].ProfileName != equipManager {
		t.Fatalf("projection = %+v (malformed %v)", projection, malformed)
	}
}

// Clearing the lead puts the manager back as it was: still on the team, as
// itself, with nothing of the role left on it.
func TestEquipHomeRole_ClearingTheRolePutsTheManagerBack(t *testing.T) {
	fx := equipFixtureWith(t, true)
	definition := fx.definitionBytes(t)
	if err := fx.equip(t); err != nil {
		t.Fatal(err)
	}
	if err := fx.adapter.UnstaffRoleFromWorkspace(context.Background(), fx.homeID, "portfolio_manager"); err != nil {
		t.Fatal(err)
	}
	home := fx.home(t)
	instances := home.GetAgentInstances()
	if len(instances) != 1 {
		t.Fatalf("the manager must stay on the team: %+v", instances)
	}
	if seat := instances[0]; seat.ID != equipInstance || seat.Name != equipManager || seat.RoleID != "manager" || seat.Role != "Manager" ||
		seat.Description != "" || seat.RoleSource != workspace.RoleSourceCreated {
		t.Fatalf("seat = %+v", seat)
	}
	state := home.GetAssistantProgramState()
	if len(state.HomeBindings.Bindings) != 0 || len(state.HomeEquipped) != 0 || state.PrimaryName != "" || state.HomeBindings.StateRevision != 2 {
		t.Fatalf("state = bindings %+v equipped %+v primary %q", state.HomeBindings, state.HomeEquipped, state.PrimaryName)
	}
	if home.EntryAgentName() != equipManager {
		t.Fatalf("the manager is still the workspace's way in: %q", home.EntryAgentName())
	}
	if _, ok := workspace.EquippedHomeRole(home, equipManager); ok {
		t.Fatal("a cleared role still lends its instructions")
	}
	if got := fx.definitionBytes(t); string(got) != string(definition) {
		t.Fatal("clearing the role rewrote the definition")
	}
	// The Base asks for a lead as before.
	owner, _, err := fx.adapter.workspaceRoleOwner(fx.homeID)
	if err != nil {
		t.Fatal(err)
	}
	if projection, malformed := fx.adapter.currentScopeProjection(owner, workspace.AssistantRoleScopeHome, ""); malformed || projection.RequiredComplete {
		t.Fatalf("projection = %+v", projection)
	}
	// And the role can be given again.
	if err := fx.equip(t); err != nil {
		t.Fatalf("re-equipping after a clear: %v", err)
	}
}

// A definition changed on disk since Ori loaded it is refused and never
// overwritten; nothing on the Base changes.
func TestEquipHomeRole_RefusesADefinitionChangedOnDisk(t *testing.T) {
	fx := equipFixtureWith(t, true)
	before := fx.home(t)
	path := filepath.Join(fx.agentsDir, equipManager, "agent_settings.json")
	edited := strings.Replace(string(fx.definitionBytes(t)), equipOwnLine, "Edited by hand outside Ori.", 1)
	if err := os.WriteFile(path, []byte(edited), 0o600); err != nil {
		t.Fatal(err)
	}
	err := fx.equip(t)
	if !errors.Is(err, agentstore.ErrStaffingSourceChanged) {
		t.Fatalf("err = %v, want the source-changed refusal", err)
	}
	after := fx.home(t)
	if len(after.GetAssistantProgramState().HomeBindings.Bindings) != 0 || len(after.GetAssistantProgramState().HomeEquipped) != 0 ||
		after.GetAgentInstances()[0] != before.GetAgentInstances()[0] {
		t.Fatalf("the Base changed: %+v", after.GetAgentInstances())
	}
	if got := fx.definitionBytes(t); string(got) != edited {
		t.Fatal("the edit made outside Ori was overwritten")
	}
}

// A Base with no copy of the manager gets one, from the fenced definition; an
// existing copy is never replaced (covered above).
func TestEquipHomeRole_WritesACopyOnlyWhenTheBaseHasNone(t *testing.T) {
	fx := equipFixtureWith(t, false)
	if err := fx.equip(t); err != nil {
		t.Fatal(err)
	}
	if prompt := fx.copyPrompt(t); !strings.Contains(prompt, equipOwnLine) || strings.Contains(prompt, equipRoleText) {
		t.Fatalf("copy prompt = %q", prompt)
	}
}

// What equip cannot do it refuses with nothing written; create and assign are
// not reachable through it.
func TestEquipHomeRole_RefusesWithNothingWritten(t *testing.T) {
	for _, tc := range []struct {
		name  string
		setup func(*equipFixture)
		equip RoleEquip
		want  error
	}{
		{"another instance", nil, RoleEquip{RoleID: "portfolio_manager", AgentName: equipManager, AgentInstanceID: "other"}, ErrConflict},
		{"renamed since", nil, RoleEquip{RoleID: "portfolio_manager", AgentName: "Old Name", AgentInstanceID: equipInstance}, ErrConflict},
		{"undeclared role", nil, RoleEquip{RoleID: "mix_engineer", AgentName: equipManager, AgentInstanceID: equipInstance}, ErrInvalid},
		{"skill not from the plugin", func(fx *equipFixture) { fx.grants.personal = map[string]bool{} }, RoleEquip{}, ErrConflict},
		{"seat already holds a Base role", func(fx *equipFixture) {
			_ = fx.workspaces.Update(fx.homeID, func(ws *workspace.Workspace) error {
				ws.AgentInstances[0].RoleID = "sample_library_manager"
				return nil
			})
		}, RoleEquip{}, ErrConflict},
		{"agent removed", func(fx *equipFixture) { _ = fx.profiles.DeleteAgent(equipManager) }, RoleEquip{}, ErrBoundAgentMissing},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fx := equipFixtureWith(t, true)
			if tc.setup != nil {
				tc.setup(fx)
			}
			before := fx.home(t)
			equip := tc.equip
			if equip.RoleID == "" {
				equip = RoleEquip{RoleID: "portfolio_manager", AgentName: equipManager, AgentInstanceID: equipInstance}
			}
			err := fx.adapter.EquipHomeRole(context.Background(), fx.homeID, equip)
			if !errors.Is(err, tc.want) {
				t.Fatalf("err = %v, want %v", err, tc.want)
			}
			after := fx.home(t)
			if len(after.GetAssistantProgramState().HomeBindings.Bindings) != 0 || len(after.GetAssistantProgramState().HomeEquipped) != 0 ||
				after.GetAgentInstances()[0] != before.GetAgentInstances()[0] {
				t.Fatalf("the Base changed: %+v", after.GetAssistantProgramState())
			}
		})
	}
}

// A repeated equip finds the role filled and changes nothing.
func TestEquipHomeRole_RepeatedEquipChangesNothing(t *testing.T) {
	fx := equipFixtureWith(t, true)
	if err := fx.equip(t); err != nil {
		t.Fatal(err)
	}
	first := fx.home(t).GetAssistantProgramState()
	if err := fx.equip(t); !errors.Is(err, ErrConflict) {
		t.Fatalf("second equip = %v", err)
	}
	if again := fx.home(t).GetAssistantProgramState(); again.HomeBindings.StateRevision != first.HomeBindings.StateRevision || len(again.HomeEquipped) != 1 {
		t.Fatalf("state changed: %+v", again)
	}
}

// A manager with no model of its own runs on Ori's default model, so the
// lead it holds reads as able to chat whenever that default can run.
func TestEquipHomeRole_ALeadWithoutAModelChatsOnOrisDefault(t *testing.T) {
	fx := equipFixtureWith(t, true)
	local, _, _ := fx.workspaces.GetWorkspaceAgent(fx.homeID, equipManager)
	local.Settings.Provider, local.Settings.Model = "", ""
	if err := fx.workspaces.SaveWorkspaceAgent(fx.homeID, equipManager, local); err != nil {
		t.Fatal(err)
	}
	if err := fx.equip(t); err != nil {
		t.Fatal(err)
	}
	read := func() StaffingRoleProjection {
		owner, _, err := fx.adapter.workspaceRoleOwner(fx.homeID)
		if err != nil {
			t.Fatal(err)
		}
		projection, _ := fx.adapter.currentScopeProjection(owner, workspace.AssistantRoleScopeHome, "")
		return projection.Roles[0]
	}
	if lead := read(); !lead.UsesDefaults || lead.ChatAvailable {
		t.Fatalf("with no default model the lead cannot chat: %+v", lead)
	}
	fx.adapter.defaults = func() (string, string) { return "claude", "claude-sonnet-5-5" }
	fx.adapter.validate = func(provider, model string) error {
		if provider == "claude" && model == "claude-sonnet-5-5" {
			return nil
		}
		return ErrInvalid
	}
	if lead := read(); !lead.UsesDefaults || !lead.ChatAvailable {
		t.Fatalf("on Ori's default the lead can chat: %+v", lead)
	}
}

// A role created or assigned is cleared as before: its holder leaves.
func TestUnstaffRoleFromWorkspace_HiredLeadStillLeaves(t *testing.T) {
	fx := equipFixtureWith(t, true)
	if err := fx.profiles.CreateAgent("Portfolio Manager", &agentstore.CreateAgentConfig{LLMProvider: "claude", Model: "claude-opus-5-5"}); err != nil {
		t.Fatal(err)
	}
	if err := fx.adapter.StaffRoleOnWorkspace(context.Background(), fx.homeID, []RoleFill{{RoleID: "portfolio_manager", Mode: StaffingModeBind, Name: "Portfolio Manager"}}); err != nil {
		t.Fatal(err)
	}
	if err := fx.adapter.UnstaffRoleFromWorkspace(context.Background(), fx.homeID, "portfolio_manager"); err != nil {
		t.Fatal(err)
	}
	instances := fx.home(t).GetAgentInstances()
	if len(instances) != 1 || instances[0].Name != equipManager || instances[0].RoleID != "manager" {
		t.Fatalf("instances = %+v", instances)
	}
}
