package chathttp

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/skills"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const equippedRolePromptText = "You are the user's named Music Portfolio Manager. ROLE-SENTINEL."

// equippedChatBase saves a Base whose entry agent leads it on top of its own
// definition (base-lead-is-your-manager).
func equippedChatBase(t *testing.T, agentName string, equipped bool) (*workspace.FileStore, *workspace.Workspace) {
	t.Helper()
	folders, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Music Production"})
	ws.AgentInstances = []workspace.AgentInstance{{ID: "mgr", Name: agentName, RoleID: "portfolio_manager", Role: "Music Portfolio Manager", RoleSource: workspace.RoleSourceCreated, EntryPoint: true}}
	state := &workspace.AssistantProgramState{
		SchemaVersion: workspace.AssistantProgramStateSchemaVersion,
		Declaration: &workspace.AssistantProgramDeclaration{Roles: []workspace.AssistantProgramRoleSpec{{
			ID: "portfolio_manager", Label: "Music Portfolio Manager", Scope: workspace.AssistantRoleScopeHome, Primary: true, Required: true,
			SystemPrompt: equippedRolePromptText, Skills: []string{"music-project-management"},
		}}},
		HomeBindings: workspace.AssistantRoleBindingSet{StateRevision: 1, Bindings: []workspace.AssistantRoleBinding{{RoleID: "portfolio_manager", AgentInstanceID: "mgr", AgentName: agentName}}},
	}
	if equipped {
		state.HomeEquipped = []workspace.AssistantEquippedRole{{RoleID: "portfolio_manager", AgentInstanceID: "mgr", AgentName: agentName, Before: workspace.AssistantEquippedSeat{RoleID: "manager", Role: "Manager"}}}
	}
	ws.SetAssistantProgramState(state)
	if err := folders.Save(ws); err != nil {
		t.Fatal(err)
	}
	return folders, ws
}

// The role's instructions reach every turn of the equipped manager in its
// Base, after its own, also when its own prompt uses prompt variables; they
// are never saved into its definition.
func TestChatTurnCarriesTheEquippedRoleAfterTheAgentsOwn(t *testing.T) {
	provider := &scriptedChatProvider{name: "claude", supportsTools: true, responses: []llm.ChatResponse{{Content: "ok"}, {Content: "ok"}}}
	h, _ := newCLIChatTestHandler(t, provider.name, "test-model", provider)
	folders, ws := equippedChatBase(t, "cli-agent", true)
	h.SetWorkspaceStore(folders)
	h.SetFileStore(folders)

	for i, own := range []string{"You are this workspace's manager. OWN-SENTINEL.", "OWN-SENTINEL in {{workspace.name}}."} {
		ag, _ := h.store.GetAgent("cli-agent")
		ag.Settings.SystemPrompt = own
		if err := h.store.SetAgent("cli-agent", ag); err != nil {
			t.Fatal(err)
		}
		body, _ := json.Marshal(chatRequest{Question: "Which songs are there?", AgentName: "cli-agent", RouteContext: &chatRouteContext{Surface: "workspace_detail", WorkspaceID: ws.ID}})
		w := httptest.NewRecorder()
		h.ChatHandler(w, httptest.NewRequest(http.MethodPost, "/api/chat", bytes.NewReader(body)))
		if w.Code != http.StatusOK || len(provider.requests) != i+1 {
			t.Fatalf("%q: did not reach the provider: %d %s", own, w.Code, w.Body.String())
		}
		got := provider.requests[i].SystemPrompt
		ownAt, roleAt := strings.Index(got, "OWN-SENTINEL"), strings.Index(got, "ROLE-SENTINEL")
		if ownAt < 0 || roleAt < 0 || roleAt < ownAt || !strings.Contains(got, "# Your role in this Base") {
			t.Fatalf("%q: the role must follow the agent's own instructions:\n%s", own, got)
		}
		if strings.Count(got, "ROLE-SENTINEL") != 1 {
			t.Fatalf("%q: the role appears more than once:\n%s", own, got)
		}
		saved, _ := h.store.GetAgent("cli-agent")
		if strings.Contains(saved.Settings.SystemPrompt, "ROLE-SENTINEL") {
			t.Fatalf("the turn saved the role into the agent: %q", saved.Settings.SystemPrompt)
		}
	}
}

// A hired lead's binding (no equip record) gets nothing extra: its role is
// already its own definition.
func TestEquippedRolePromptOnlyForAnEquippedSeat(t *testing.T) {
	folders, ws := equippedChatBase(t, "Portfolio Manager", false)
	h := &Handler{workspaceStore: folders}
	route := normalizedChatRouteContext{Surface: "workspace_detail", WorkspaceID: ws.ID, AgentName: "Portfolio Manager"}
	if got := h.equippedRolePrompt(route); got != "" {
		t.Fatalf("a hired lead got the equipped section: %q", got)
	}
	folders, ws = equippedChatBase(t, "Music Production Manager", true)
	h = &Handler{workspaceStore: folders}
	route = normalizedChatRouteContext{Surface: "workspace_detail", WorkspaceID: ws.ID, AgentName: "Music Production Manager"}
	if got := h.equippedRolePrompt(route); !strings.Contains(got, "ROLE-SENTINEL") {
		t.Fatalf("equipped section = %q", got)
	}
	route.WorkspaceID = ""
	if got := h.equippedRolePrompt(route); got != "" {
		t.Fatalf("outside its Base the manager got the role: %q", got)
	}
}

// The role's skills come after the agent's own, whichever way those resolved.
func TestBuildSystemPromptWithSkills_AppendsRoleSkills(t *testing.T) {
	role := []workspace.ResolvedSkill{{Name: "music-project-management", Prompt: "Read the song list."}}
	h := &Handler{skillsManager: &mockSkillsManager{enabledSkills: []skills.Skill{{Name: "notes", Prompt: "Keep notes."}}}}

	fallback := h.buildSystemPromptWithSkills(&resolvedChatAgent{Agent: &agent.Agent{}, RoleSkills: role}, "manager", "own prompt")
	if !strings.Contains(fallback, "## notes") || !strings.Contains(fallback, "## music-project-management") ||
		strings.Index(fallback, "## notes") > strings.Index(fallback, "## music-project-management") {
		t.Fatalf("direct skills then role skills:\n%s", fallback)
	}
	resolved := h.buildSystemPromptWithSkills(&resolvedChatAgent{Agent: &agent.Agent{},
		EffectiveSkills: []workspace.ResolvedSkill{{Name: "planning", Prompt: "Plan."}}, RoleSkills: role}, "manager", "own prompt")
	if !strings.Contains(resolved, "## planning") || !strings.Contains(resolved, "## music-project-management") || strings.Contains(resolved, "## notes") {
		t.Fatalf("workspace skills then role skills:\n%s", resolved)
	}
	if plain := h.buildSystemPromptWithSkills(&resolvedChatAgent{Agent: &agent.Agent{}}, "", "own prompt"); plain != "own prompt" {
		t.Fatalf("no skills = %q", plain)
	}
}
