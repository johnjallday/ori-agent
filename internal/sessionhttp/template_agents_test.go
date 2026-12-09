package sessionhttp

import (
	"errors"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/charactercatalog"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/session"
	agentstore "github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacemanager"
	"github.com/johnjallday/ori-agent/internal/workspaceroles"
)

// stagedCharacter returns an assignable catalog character and the version the
// server records for it, for the create paths that stage a face.
func stagedCharacter(t *testing.T) (string, int) {
	t.Helper()
	cat, err := charactercatalog.Load()
	if err != nil {
		t.Fatalf("load catalog: %v", err)
	}
	working := cat.Working()
	if len(working) == 0 {
		t.Fatal("the catalog declares no working character")
	}
	return string(working[0].ID), working[0].EntryVersion
}

func rosterTemplate(specs ...projecttemplates.AgentSpec) projecttemplates.Template {
	return projecttemplates.Template{Agents: specs}
}

func wsHasAgent(ws *session.Workspace, name string) bool {
	for _, inst := range ws.AgentInstances {
		if inst.Name == name {
			return true
		}
	}
	return false
}

type fakeSystemModelReader struct {
	provider        string
	model           string
	reasoningEffort string
}

func (f fakeSystemModelReader) GetSystemModel() (string, string) {
	return f.provider, f.model
}

func (f fakeSystemModelReader) GetSystemReasoningEffort() string {
	return f.reasoningEffort
}

func TestSeedTemplateAgents_CreatesRosterAndSetsEntry(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()

	ws := &session.Workspace{ID: "ws1", Name: "Campaign"}
	tpl := rosterTemplate(
		projecttemplates.AgentSpec{Name: "Lead", Role: "orchestrator", SystemPrompt: "run it"},
		projecttemplates.AgentSpec{Name: "Writer"},
		projecttemplates.AgentSpec{Name: "Editor"},
	)

	res := handler.seedTemplateAgents(ws, tpl)

	if !res.EntrySet {
		t.Fatal("expected EntrySet true")
	}
	if len(res.Warnings) != 0 {
		t.Fatalf("expected no warnings, got %v", res.Warnings)
	}
	for _, name := range []string{"Lead", "Writer", "Editor"} {
		if _, ok := handler.agentStore.GetAgent(name); !ok {
			t.Fatalf("expected agent %q to be created", name)
		}
		if !wsHasAgent(ws, name) {
			t.Fatalf("expected workspace to list agent %q", name)
		}
	}
	if got := currentWorkspaceEntryAgentName(ws); got != "Lead" {
		t.Fatalf("expected entry agent Lead, got %q", got)
	}
}

func TestSeedTemplateAgents_BlankModelInheritsSystemModel(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()
	handler.SetSystemModelReader(fakeSystemModelReader{
		provider:        "codex",
		model:           "gpt-5.3-codex",
		reasoningEffort: "high",
	})

	ws := &session.Workspace{ID: "ws1", Name: "Campaign"}
	tpl := rosterTemplate(projecttemplates.AgentSpec{Name: "Lead", Role: "orchestrator"})

	res := handler.seedTemplateAgents(ws, tpl)

	if !res.EntrySet {
		t.Fatal("expected EntrySet true")
	}
	created, ok := handler.agentStore.GetAgent("Lead")
	if !ok {
		t.Fatal("expected Lead agent to be created")
	}
	if created.Settings.Model != "gpt-5.3-codex" {
		t.Fatalf("model = %q, want gpt-5.3-codex", created.Settings.Model)
	}
	if created.Settings.Provider != "codex" {
		t.Fatalf("provider = %q, want codex", created.Settings.Provider)
	}
	if created.Settings.ReasoningEffort != "high" {
		t.Fatalf("reasoning effort = %q, want high", created.Settings.ReasoningEffort)
	}
}

func TestSeedTemplateAgents_ExplicitModelWinsOverSystemModel(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()
	handler.SetSystemModelReader(fakeSystemModelReader{
		provider: "codex",
		model:    "gpt-5.3-codex",
	})

	ws := &session.Workspace{ID: "ws1", Name: "Campaign"}
	tpl := rosterTemplate(projecttemplates.AgentSpec{Name: "Lead", Model: "gpt-5-mini"})

	res := handler.seedTemplateAgents(ws, tpl)

	if !res.EntrySet {
		t.Fatal("expected EntrySet true")
	}
	created, ok := handler.agentStore.GetAgent("Lead")
	if !ok {
		t.Fatal("expected Lead agent to be created")
	}
	if created.Settings.Model != "gpt-5-mini" {
		t.Fatalf("model = %q, want explicit gpt-5-mini", created.Settings.Model)
	}
	if created.Settings.Provider != "" {
		t.Fatalf("provider = %q, want empty provider for explicit model-only template", created.Settings.Provider)
	}
}

func TestBuildTemplateAgentPlan_AssistantProgramExposesCreateWizardHirePlan(t *testing.T) {
	handler := &Handler{}
	plan := handler.buildTemplateAgentPlan(projecttemplates.Template{
		ID:     "plugin:neutral:project",
		Agents: []projecttemplates.AgentSpec{{Name: "Legacy Auto Seed"}},
		AssistantProgram: &agentworkspace.AssistantProgramDeclaration{
			SchemaVersion: 1, ID: "project-guide", StationName: "Guide Home", DefaultPrimaryName: "Guide",
			Roles:  []agentworkspace.AssistantProgramRoleSpec{{ID: "guide", Label: "Guide", Primary: true, SystemPrompt: "Coordinate"}},
			Stages: []agentworkspace.AssistantProgramStageSpec{{ID: "helper", Label: "Helper"}},
		},
	})
	if plan.HasAgents || len(plan.Agents) != 0 || plan.EntryAgentName != "" {
		t.Fatalf("assistant program leaked ordinary template agents: %+v", plan)
	}
	if plan.AssistantProgram == nil || plan.AssistantProgram.ID != "project-guide" || len(plan.AssistantProgram.Roles) != 1 || len(plan.AssistantProgram.Stages) != 1 {
		t.Fatalf("assistant create-wizard plan = %+v", plan.AssistantProgram)
	}
	if plan.AssistantProgram.Roles[0].Label != "Guide" || !plan.AssistantProgram.Roles[0].Primary {
		t.Fatalf("assistant role plan = %+v", plan.AssistantProgram.Roles)
	}
	if len(plan.Warnings) != 0 {
		t.Fatalf("assistant wizard should not be presented as a warning: %v", plan.Warnings)
	}
}

func TestBuildTemplateAgentPlan_ExposesExistingSharedRosterWithoutOfferingRename(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()
	handler.SetWorkspaceTaskStore(session.NewWorkspaceStoreAdapter(handler.store))

	declaration := &agentworkspace.AssistantProgramDeclaration{
		SchemaVersion: 1, ID: "project-guide", StationName: "Guide Home", DefaultPrimaryName: "Guide",
		Roles: []agentworkspace.AssistantProgramRoleSpec{
			{ID: "guide", Label: "Guide", Primary: true, SystemPrompt: "Coordinate"},
			{ID: "reviewer", Label: "Reviewer", SystemPrompt: "Review"},
		},
		Stages: []agentworkspace.AssistantProgramStageSpec{{ID: "helper", Label: "Helper"}},
	}
	station := agentworkspace.NewWorkspace(agentworkspace.CreateWorkspaceParams{Name: "Guide Home"})
	station.OwnerUserID = "local"
	station.SetAssistantProgramState(&agentworkspace.AssistantProgramState{
		SchemaVersion: 1,
		StateRevision: 3,
		Key: agentworkspace.AssistantProgramKey{
			OwnerUserID: "local", PluginID: "neutral", ProgramID: "project-guide",
		},
		Declaration: declaration,
		Hired:       true,
		PrimaryName: "June",
		Provider:    "ollama",
		Model:       "gemma",
		Roster: []agentworkspace.AssistantRoleBinding{
			{RoleID: "guide", AgentInstanceID: "guide-1", AgentName: "June"},
			{RoleID: "reviewer", AgentInstanceID: "reviewer-1", AgentName: "Reviewer"},
		},
	})
	if err := handler.workspaceTaskStore.Save(station); err != nil {
		t.Fatalf("save station: %v", err)
	}

	plan := handler.buildTemplateAgentPlanForOwner(projecttemplates.Template{
		ID:               "plugin:neutral:project",
		PluginOwner:      &agentworkspace.PluginTemplateOwner{PluginID: "neutral"},
		AssistantProgram: declaration,
	}, "local")
	program := plan.AssistantProgram
	if program == nil || !program.ExistingHired || program.ExistingProvider != "ollama" || program.ExistingModel != "gemma" {
		t.Fatalf("existing assistant plan = %+v", program)
	}
	if program.Roles[0].AgentName != "June" || program.Roles[1].AgentName != "Reviewer" {
		t.Fatalf("existing role bindings = %+v", program.Roles)
	}

	// Scoped programs reuse only an explicit Home binding. Legacy roster
	// evidence must not become access for a new project.
	declaration.SchemaVersion = 2
	declaration.Roles[0].Scope = agentworkspace.AssistantRoleScopeHome
	declaration.Roles[1].Scope = agentworkspace.AssistantRoleScopeProject
	state := station.GetAssistantProgramState()
	state.SchemaVersion = agentworkspace.AssistantProgramStateSchemaVersion
	state.Declaration = declaration
	state.HomeBindings = agentworkspace.AssistantRoleBindingSet{StateRevision: 1, Bindings: []agentworkspace.AssistantRoleBinding{{RoleID: "guide", AgentInstanceID: "guide-1", AgentName: "June"}}}
	station.SetAssistantProgramState(state)
	station.Name = "My Studio"
	if err := handler.workspaceTaskStore.Save(station); err != nil {
		t.Fatal(err)
	}
	scoped := handler.buildTemplateAgentPlanForOwner(projecttemplates.Template{ID: "plugin:neutral:project", PluginOwner: &agentworkspace.PluginTemplateOwner{PluginID: "neutral"}, AssistantProgram: declaration}, "local").AssistantProgram
	if scoped == nil || scoped.ExistingHired || scoped.StationName != "My Studio" || scoped.Roles[0].AgentName != "June" || scoped.Roles[1].AgentName != "" {
		t.Fatalf("Home implied a staffed project: %+v", scoped)
	}
}

func TestBuildTemplateAgentPlan_CreateReuseAndSystemModel(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()
	handler.SetSystemModelReader(fakeSystemModelReader{
		provider:        "codex",
		model:           "gpt-5.3-codex",
		reasoningEffort: "high",
	})
	if err := handler.agentStore.CreateAgent("Shared", &agentstore.CreateAgentConfig{
		Model:        "gpt-5-mini",
		LLMProvider:  "openai",
		SystemPrompt: "saved shared prompt",
	}); err != nil {
		t.Fatalf("pre-create agent: %v", err)
	}

	tpl := rosterTemplate(
		projecttemplates.AgentSpec{
			Name: "Shared", Role: "researcher", Model: "ignored-model",
			SystemPrompt: "blueprint shared prompt",
			Tools:        projecttemplates.ToolDefaults{Skills: []string{"blueprint-research"}},
		},
		projecttemplates.AgentSpec{Name: "Fresh", Role: "orchestrator", SystemPrompt: "fresh prompt", Tools: projecttemplates.ToolDefaults{Skills: []string{"planning"}}},
	)
	tpl.ID = "launch"
	tpl.Name = "Launch"

	plan := handler.buildTemplateAgentPlan(tpl)

	if !plan.HasAgents || plan.EntryAgentName != "Shared" {
		t.Fatalf("unexpected plan header: %+v", plan)
	}
	if !plan.SystemModelConfigured || plan.SystemProvider != "codex" || plan.SystemModel != "gpt-5.3-codex" {
		t.Fatalf("unexpected system model fields: %+v", plan)
	}
	if len(plan.Agents) != 2 {
		t.Fatalf("expected 2 planned agents, got %d", len(plan.Agents))
	}
	if plan.Agents[0].Action != "reuse" || plan.Agents[0].Model != "gpt-5-mini" || plan.Agents[0].ModelSource != "existing" {
		t.Fatalf("unexpected reused agent plan: %+v", plan.Agents[0])
	}
	if plan.Agents[0].SystemPrompt != "saved shared prompt" {
		t.Fatalf("expected existing prompt to be surfaced, got %q", plan.Agents[0].SystemPrompt)
	}
	recommended := plan.Agents[0].Recommended
	if recommended == nil || recommended.Role != "researcher" || recommended.Model != "ignored-model" || recommended.SystemPrompt != "blueprint shared prompt" {
		t.Fatalf("expected blueprint setup to remain available for a customized copy, got %+v", recommended)
	}
	if len(recommended.Tools.Skills) != 1 || recommended.Tools.Skills[0] != "blueprint-research" {
		t.Fatalf("recommended blueprint tools = %+v", recommended.Tools)
	}
	if plan.Agents[1].Action != "create" || plan.Agents[1].Model != "gpt-5.3-codex" || plan.Agents[1].Provider != "codex" || plan.Agents[1].ModelSource != "system" {
		t.Fatalf("unexpected created agent plan: %+v", plan.Agents[1])
	}
	if plan.Agents[1].SystemPrompt != "fresh prompt" {
		t.Fatalf("expected template prompt to be surfaced, got %q", plan.Agents[1].SystemPrompt)
	}
	if len(plan.Agents[1].Tools.Skills) != 1 || plan.Agents[1].Tools.Skills[0] != "planning" {
		t.Fatalf("expected planned tools to be preserved, got %+v", plan.Agents[1].Tools)
	}
	if len(plan.Warnings) != 1 || !strings.Contains(plan.Warnings[0], "Shared") {
		t.Fatalf("expected reuse warning for Shared, got %v", plan.Warnings)
	}
}

func TestApplyTemplateAgentOverrides_UpdatesEditableFieldsAndPreservesTools(t *testing.T) {
	name := "Edited Lead"
	model := "gpt-5.7"
	provider := "codex"
	prompt := "Lead the workspace."
	idx := 0
	tpl := rosterTemplate(projecttemplates.AgentSpec{
		Name:  "Lead",
		Model: "gpt-5-mini",
		Tools: projecttemplates.ToolDefaults{Skills: []string{"planning"}},
	})

	next, err := applyTemplateAgentOverrides(tpl, []templateAgentOverride{{
		Index:        &idx,
		Name:         &name,
		Model:        &model,
		Provider:     &provider,
		SystemPrompt: &prompt,
	}})
	if err != nil {
		t.Fatalf("apply overrides: %v", err)
	}
	got := next.Agents[0]
	if got.Name != "Edited Lead" || got.Model != "gpt-5.7" || got.Provider != "codex" || got.SystemPrompt != "Lead the workspace." {
		t.Fatalf("editable fields not applied: %+v", got)
	}
	if len(got.Tools.Skills) != 1 || got.Tools.Skills[0] != "planning" {
		t.Fatalf("tools should be preserved, got %+v", got.Tools)
	}
}

func TestTemplateAgentReasoningEffort_OverrideAppliesOnlyWhereAccepted(t *testing.T) {
	idx := 0
	effort := " Max "
	tpl := rosterTemplate(projecttemplates.AgentSpec{Name: "Lead", Model: "opus", Provider: "claude_code"})
	next, err := applyTemplateAgentOverrides(tpl, []templateAgentOverride{{Index: &idx, ReasoningEffort: &effort}})
	if err != nil {
		t.Fatalf("apply overrides: %v", err)
	}
	if next.Agents[0].ReasoningEffort != "max" {
		t.Fatalf("override reasoning effort = %q, want max", next.Agents[0].ReasoningEffort)
	}
	unknown := "extreme"
	if _, err := applyTemplateAgentOverrides(tpl, []templateAgentOverride{{Index: &idx, ReasoningEffort: &unknown}}); err == nil {
		t.Fatal("expected an unknown reasoning effort to be refused")
	}

	h := &Handler{}
	for _, tc := range []struct {
		spec projecttemplates.AgentSpec
		want string
	}{
		{projecttemplates.AgentSpec{Model: "opus", Provider: "claude_code", ReasoningEffort: "max"}, "max"},
		{projecttemplates.AgentSpec{Model: "gpt-5.6-sol", Provider: "codex", ReasoningEffort: "high"}, "high"},
		{projecttemplates.AgentSpec{Model: "gpt-5.6-sol", Provider: "codex", ReasoningEffort: "max"}, ""},
		{projecttemplates.AgentSpec{Model: "claude-opus-5", Provider: "claude", ReasoningEffort: "high"}, ""},
	} {
		if _, _, got, _ := h.templateAgentModelDefaults(tc.spec); got != tc.want {
			t.Errorf("templateAgentModelDefaults(%s/%s, %q) effort = %q, want %q",
				tc.spec.Provider, tc.spec.Model, tc.spec.ReasoningEffort, got, tc.want)
		}
	}
}

func TestNormalizeRoleStaffing_ReasoningEffort(t *testing.T) {
	staffing, err := normalizeRoleStaffing([]roleStaffingInput{{
		RoleID: "lead", Name: "Lead", Provider: "claude_code", Model: "opus", ReasoningEffort: " XHIGH ",
	}})
	if err != nil {
		t.Fatal(err)
	}
	if got := staffing["lead"].ReasoningEffort; got != "xhigh" {
		t.Fatalf("reasoning_effort = %q, want xhigh", got)
	}
	if got := roleStaffedSpec(projecttemplates.AgentSpec{Name: "Lead"}, staffing["lead"]).ReasoningEffort; got != "xhigh" {
		t.Fatalf("role-staffed spec reasoning_effort = %q, want xhigh", got)
	}
	if _, err := normalizeRoleStaffing([]roleStaffingInput{{RoleID: "lead", Name: "Lead", ReasoningEffort: "extreme"}}); err == nil {
		t.Fatal("expected an unknown reasoning effort to be refused")
	}
	if _, err := normalizeRoleStaffing([]roleStaffingInput{{RoleID: "lead", Name: "Lead", Mode: "assign", ReasoningEffort: "high"}}); err == nil {
		t.Fatal("expected assign to refuse a reasoning effort it cannot apply")
	}
}

// A face staged in the wizard's Create form for a role reaches the agent that
// role creates, with the catalog version assigned by the server; an assign
// cannot carry one, and an invalid one is refused before anything is created.
func TestNormalizeRoleStaffing_Appearance(t *testing.T) {
	id, version := stagedCharacter(t)
	staffing, err := normalizeRoleStaffing([]roleStaffingInput{{
		RoleID: "lead", Name: "Lead",
		Appearance: &types.AgentAppearance{
			Mode:      types.AppearanceModeCharacter,
			Character: &types.CharacterAppearance{CatalogID: id},
		},
	}})
	if err != nil {
		t.Fatal(err)
	}
	got := staffing["lead"].Appearance
	if got == nil || got.CharacterCatalogID() != id || got.CharacterCatalogVersion() != version {
		t.Fatalf("staffing appearance = %#v, want %s@%d", got, id, version)
	}
	blueprint := projecttemplates.AgentSpec{
		Name:       "Lead",
		Appearance: &types.AgentAppearance{Mode: types.AppearanceModeGenerated, Generated: &types.GeneratedAppearance{Color: "#112233"}},
	}
	spec := roleStaffedSpec(blueprint, staffing["lead"])
	if spec.Appearance.CharacterCatalogID() != id || spec.Appearance.Mode != types.AppearanceModeCharacter {
		t.Fatalf("role-staffed spec appearance = %#v, want the staged character", spec.Appearance)
	}
	// Nothing staged keeps the blueprint's own declaration.
	plain, _ := normalizeRoleStaffing([]roleStaffingInput{{RoleID: "lead", Name: "Lead"}})
	if kept := roleStaffedSpec(blueprint, plain["lead"]).Appearance; kept.GeneratedColor() != "#112233" {
		t.Fatalf("an unstaged role lost the blueprint appearance: %#v", kept)
	}

	if _, err := normalizeRoleStaffing([]roleStaffingInput{{
		RoleID: "lead", Name: "Lead", Mode: "assign",
		Appearance: &types.AgentAppearance{Character: &types.CharacterAppearance{CatalogID: id}},
	}}); err == nil {
		t.Fatal("expected assign to refuse an appearance it cannot apply")
	}
	if _, err := normalizeRoleStaffing([]roleStaffingInput{{
		RoleID: "lead", Name: "Lead",
		Appearance: &types.AgentAppearance{Uploaded: &types.UploadedAppearance{Image: "face.png"}},
	}}); err == nil || !strings.Contains(err.Error(), "lead") {
		t.Fatalf("expected a staged upload to be refused naming the role, got %v", err)
	}
}

func TestApplyTemplateAgentOverrides_Appearance(t *testing.T) {
	id, version := stagedCharacter(t)
	idx := 0
	tpl := rosterTemplate(projecttemplates.AgentSpec{Name: "Lead", Model: "gpt-5-mini"})
	next, err := applyTemplateAgentOverrides(tpl, []templateAgentOverride{{
		Index: &idx,
		Appearance: &types.AgentAppearance{
			Mode:      types.AppearanceModeCharacter,
			Character: &types.CharacterAppearance{CatalogID: id},
		},
	}})
	if err != nil {
		t.Fatalf("apply overrides: %v", err)
	}
	got := next.Agents[0].Appearance
	if got == nil || got.Mode != types.AppearanceModeCharacter || got.CharacterCatalogID() != id || got.CharacterCatalogVersion() != version {
		t.Fatalf("override appearance = %#v, want %s@%d", got, id, version)
	}
	if next.Agents[0].Model != "gpt-5-mini" {
		t.Fatalf("an appearance override changed the model: %+v", next.Agents[0])
	}

	_, err = applyTemplateAgentOverrides(tpl, []templateAgentOverride{{
		Index:      &idx,
		Appearance: &types.AgentAppearance{Character: &types.CharacterAppearance{CatalogID: "no-such-character"}},
	}})
	var validation *templateAgentOverrideValidationError
	if !errors.As(err, &validation) || validation.Field != "appearance" {
		t.Fatalf("expected an appearance validation error, got %v", err)
	}
}

func TestApplyTemplateAgentOverrides_RejectsDuplicateNames(t *testing.T) {
	name := "Writer"
	idx := 0
	tpl := rosterTemplate(
		projecttemplates.AgentSpec{Name: "Lead"},
		projecttemplates.AgentSpec{Name: "Writer"},
	)

	if _, err := applyTemplateAgentOverrides(tpl, []templateAgentOverride{{
		Index: &idx,
		Name:  &name,
	}}); err == nil {
		t.Fatal("expected duplicate name error")
	}
}

func TestSeedTemplateAgents_ReuseOnNameMatchDoesNotMutate(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()

	if err := handler.agentStore.CreateAgent("Shared", &agentstore.CreateAgentConfig{SystemPrompt: "ORIGINAL"}); err != nil {
		t.Fatalf("pre-create agent: %v", err)
	}

	ws := &session.Workspace{ID: "ws1", Name: "Campaign"}
	tpl := rosterTemplate(
		projecttemplates.AgentSpec{Name: "Shared", SystemPrompt: "IGNORED-ON-REUSE", Model: "some-model"},
		projecttemplates.AgentSpec{Name: "Fresh", SystemPrompt: "new"},
	)

	res := handler.seedTemplateAgents(ws, tpl)

	if !res.EntrySet {
		t.Fatal("expected EntrySet true")
	}
	reused, ok := handler.agentStore.GetAgent("Shared")
	if !ok {
		t.Fatal("expected reused agent to still exist")
	}
	if reused.Settings.SystemPrompt != "ORIGINAL" {
		t.Fatalf("reused agent was mutated: prompt = %q", reused.Settings.SystemPrompt)
	}
	if got := currentWorkspaceEntryAgentName(ws); got != "Shared" {
		t.Fatalf("expected entry agent Shared, got %q", got)
	}
	if _, ok := handler.agentStore.GetAgent("Fresh"); !ok {
		t.Fatal("expected unmatched specialist to be created")
	}

	// The reused "Shared" agent must produce exactly one visible reuse notice;
	// the freshly-created "Fresh" must not (PRD FR7).
	if len(res.ReuseNotices) != 1 {
		t.Fatalf("expected 1 reuse notice, got %d: %v", len(res.ReuseNotices), res.ReuseNotices)
	}
	if !strings.Contains(res.ReuseNotices[0], "Shared") {
		t.Errorf("expected reuse notice to name 'Shared', got %q", res.ReuseNotices[0])
	}
}

func TestSeedTemplateAgents_EmptyRosterNoop(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()

	ws := &session.Workspace{ID: "ws1", Name: "Plain"}
	res := handler.seedTemplateAgents(ws, projecttemplates.Template{})

	if res.EntrySet || len(res.Warnings) != 0 {
		t.Fatalf("expected empty no-op, got EntrySet=%v warnings=%v", res.EntrySet, res.Warnings)
	}
	if len(ws.AgentInstances) != 0 || currentWorkspaceEntryAgentName(ws) != "" {
		t.Fatalf("expected no agents seeded, got %v / %q", ws.AgentInstances, currentWorkspaceEntryAgentName(ws))
	}
}

func TestBlankWorkspaceTemplate_SeedsTheWorkspacesOwnManager(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()

	tpl := handler.blankWorkspaceTemplate("Plain")
	if !tpl.HasAgents() || len(tpl.Agents) != 1 || tpl.Agents[0].Name != "Plain Manager" {
		t.Fatalf("expected one proposed manager named Plain Manager, got %#v", tpl.Agents)
	}

	before := handler.buildTemplateAgentPlan(tpl)
	if before.Agents[0].Action != "create" || before.Agents[0].RoleID != blankManagerRoleID {
		t.Fatalf("blank plan = %#v, want a create into the manager role", before.Agents[0])
	}

	ws := &session.Workspace{ID: "ws-blank", Name: "Plain"}
	res := handler.seedTemplateAgents(ws, tpl)

	if !res.EntrySet || currentWorkspaceEntryAgentName(ws) != "Plain Manager" {
		t.Fatalf("expected Plain Manager as entry agent, got EntrySet=%v entry=%q", res.EntrySet, currentWorkspaceEntryAgentName(ws))
	}
	created, ok := handler.agentStore.GetAgent("Plain Manager")
	if !ok {
		t.Fatal("expected Plain Manager to be created")
	}
	if strings.TrimSpace(created.Settings.SystemPrompt) == "" {
		t.Fatal("expected the manager to carry a system prompt")
	}
	if !created.WorkspaceManager.ManagesWorkspace("ws-blank") {
		t.Fatalf("manager provenance = %#v, want ws-blank", created.WorkspaceManager)
	}
	if len(res.OwnedNames) != 1 || res.OwnedNames[0] != "Plain Manager" {
		t.Fatalf("the create must own its manager for rollback, owned=%v", res.OwnedNames)
	}
	if instance := ws.AgentInstances[0]; instance.RoleID != blankManagerRoleID {
		t.Fatalf("manager attachment = %#v, want role %q", instance, blankManagerRoleID)
	}

	// A second Blank workspace with the same name gets a manager of its own,
	// never the first one by name match.
	next := handler.buildTemplateAgentPlan(handler.blankWorkspaceTemplate("Plain"))
	if next.EntryAgentName != "Plain Manager 2" || next.Agents[0].Action != "create" {
		t.Fatalf("second Blank plan = entry %q action %q, want a new Plain Manager 2", next.EntryAgentName, next.Agents[0].Action)
	}
}

// The Manager row (and the hire dialog that reads it) says what the role does
// for the person. The agent's instructions, which speak to the agent, are
// unchanged and are still what the role proposes.
func TestBlankWorkspaceRoles_DescribeTheManagerForThePerson(t *testing.T) {
	roles := blankWorkspaceRoles()
	if len(roles) != 1 || roles[0].ID != blankManagerRoleID {
		t.Fatalf("roles = %#v", roles)
	}
	if roles[0].Description != workspacemanager.RoleDescription {
		t.Fatalf("manager description = %q", roles[0].Description)
	}
	if strings.HasPrefix(roles[0].Description, "You ") {
		t.Fatalf("the description speaks to the agent: %q", roles[0].Description)
	}
	if roles[0].Proposed == nil || roles[0].Proposed.SystemPrompt != workspacemanager.Prompt {
		t.Fatalf("proposed instructions changed: %#v", roles[0].Proposed)
	}

	documents := workspaceroles.FromTemplateAgents(blankWorkspaceDeclaration("Documents Manager", documentsPurpose).Agents)
	if len(documents) != 1 || strings.HasPrefix(documents[0].Description, "You ") || documents[0].Description == "" {
		t.Fatalf("documents manager = %#v", documents)
	}
	group := workspaceroles.FromTemplateAgents(deferredGroupTeam("Studio").Agents)
	if len(group) != 1 || strings.HasPrefix(group[0].Description, "You ") || group[0].Description == "" {
		t.Fatalf("group manager = %#v", group)
	}
}

func TestCanonicalAgentRole(t *testing.T) {
	if got := canonicalAgentRole("Orchestrator"); got != "orchestrator" {
		t.Fatalf("role Orchestrator -> %q", got)
	}
	// cli_agent is a non-goal and must not pass through.
	if got := canonicalAgentRole("cli_agent"); got != "" {
		t.Fatalf("cli_agent should be excluded, got %q", got)
	}
}

func TestSeedTemplateAgents_TracksCreatedAgentsWithTools(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()

	if err := handler.agentStore.CreateAgent("Reused", &agentstore.CreateAgentConfig{}); err != nil {
		t.Fatalf("pre-create: %v", err)
	}

	ws := &session.Workspace{ID: "ws1", Name: "Campaign"}
	tpl := rosterTemplate(
		projecttemplates.AgentSpec{Name: "NewLead", Tools: projecttemplates.ToolDefaults{Skills: []string{"plan"}}},
		projecttemplates.AgentSpec{Name: "Reused", Tools: projecttemplates.ToolDefaults{Skills: []string{"ignored"}}},
		projecttemplates.AgentSpec{Name: "NewWriter"}, // no tools
		projecttemplates.AgentSpec{Name: "NewDesigner", Tools: projecttemplates.ToolDefaults{MCPServers: []string{"drive"}}},
	)

	res := handler.seedTemplateAgents(ws, tpl)

	// Only newly-created agents that declare tools are tracked for binding:
	// the reused agent and the tool-less agent are excluded.
	if len(res.Created) != 2 {
		t.Fatalf("expected 2 tracked agents, got %d (%+v)", len(res.Created), res.Created)
	}
	if res.Created[0].Name != "NewLead" || res.Created[1].Name != "NewDesigner" {
		t.Fatalf("unexpected tracked agents: %+v", res.Created)
	}
	if res.Created[0].Tools.Skills[0] != "plan" {
		t.Fatalf("tools not carried: %+v", res.Created[0].Tools)
	}
}

func TestBindSeededAgentTools(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()

	var calls []string
	handler.SetAgentToolApplier(func(workspaceID, agentName string, tools projecttemplates.ToolDefaults) ([]string, []string) {
		calls = append(calls, agentName)
		if agentName == "Missing" {
			return nil, []string{"skill:foo"}
		}
		return []string{"skill:ok"}, nil
	})

	created := []createdAgent{
		{Name: "Good", Tools: projecttemplates.ToolDefaults{Skills: []string{"ok"}}},
		{Name: "Missing", Tools: projecttemplates.ToolDefaults{Skills: []string{"foo"}}},
		{Name: "Empty"}, // no tools -> applier not called
	}

	warnings := handler.bindSeededAgentTools("ws1", created)

	if len(calls) != 2 || calls[0] != "Good" || calls[1] != "Missing" {
		t.Fatalf("applier called for %v, want [Good Missing]", calls)
	}
	if len(warnings) != 1 {
		t.Fatalf("expected 1 warning, got %v", warnings)
	}
	if !strings.Contains(warnings[0], "Missing") || !strings.Contains(warnings[0], "skill:foo") {
		t.Fatalf("warning missing detail: %q", warnings[0])
	}
}

func TestBindSeededAgentTools_NoApplierOrEmpty(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()

	// No applier wired -> no-op.
	if w := handler.bindSeededAgentTools("ws1", []createdAgent{{Name: "A", Tools: projecttemplates.ToolDefaults{Skills: []string{"x"}}}}); w != nil {
		t.Fatalf("expected nil warnings without an applier, got %v", w)
	}
	// Applier wired but no created agents -> no-op.
	handler.SetAgentToolApplier(func(string, string, projecttemplates.ToolDefaults) ([]string, []string) {
		t.Fatal("applier should not be called for an empty roster")
		return nil, nil
	})
	if w := handler.bindSeededAgentTools("ws1", nil); w != nil {
		t.Fatalf("expected nil warnings for empty created list, got %v", w)
	}
}

// stubAgentStore embeds the store interface so only the two methods the seeder
// uses need bodies; existing holds names that GetAgent reports as present, and
// CreateAgent always fails so the seeding failure paths can be exercised.
type stubAgentStore struct {
	agentstore.Store
	existing map[string]*agent.Agent
}

func (s *stubAgentStore) GetAgent(name string) (*agent.Agent, bool) {
	a, ok := s.existing[name]
	return a, ok
}

func (s *stubAgentStore) CreateAgent(string, *agentstore.CreateAgentConfig) error {
	return errors.New("boom")
}

func TestSeedTemplateAgents_EntryFailureFallsBack(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()
	handler.SetAgentStore(&stubAgentStore{existing: map[string]*agent.Agent{}})

	ws := &session.Workspace{ID: "ws1", Name: "Campaign"}
	tpl := rosterTemplate(
		projecttemplates.AgentSpec{Name: "Lead"},
		projecttemplates.AgentSpec{Name: "Writer"},
	)

	res := handler.seedTemplateAgents(ws, tpl)

	if res.EntrySet {
		t.Fatal("expected EntrySet false when the entry agent fails")
	}
	if len(res.Warnings) != 1 {
		t.Fatalf("expected one warning, got %v", res.Warnings)
	}
	if len(ws.AgentInstances) != 0 || currentWorkspaceEntryAgentName(ws) != "" {
		t.Fatal("expected workspace left agent-less so the prompt fires")
	}
}

func TestSeedTemplateAgents_SpecialistFailureContinues(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()
	// Entry "Lead" already exists (reused, no create); specialist "Writer" is
	// unmatched and CreateAgent fails for it.
	handler.SetAgentStore(&stubAgentStore{existing: map[string]*agent.Agent{
		"Lead": {},
	}})

	ws := &session.Workspace{ID: "ws1", Name: "Campaign"}
	tpl := rosterTemplate(
		projecttemplates.AgentSpec{Name: "Lead"},
		projecttemplates.AgentSpec{Name: "Writer"},
	)

	res := handler.seedTemplateAgents(ws, tpl)

	if !res.EntrySet {
		t.Fatal("expected entry agent set from the reused agent")
	}
	if len(res.Warnings) != 1 {
		t.Fatalf("expected one specialist warning, got %v", res.Warnings)
	}
	if currentWorkspaceEntryAgentName(ws) != "Lead" {
		t.Fatalf("expected entry Lead, got %q", currentWorkspaceEntryAgentName(ws))
	}
	if wsHasAgent(ws, "Writer") {
		t.Fatal("failed specialist should not be attached")
	}
}
