package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectstaffing"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func adviceFixture(t *testing.T) (*Handler, *resourceSummaryFixture, *[]llm.ChatRequest) {
	t.Helper()
	f := newResourceSummaryFixture(t)
	home, app := &f.installed[0], &f.installed[1]
	app.Version = "0.15.0"
	app.WorkspaceSurfaces = &plugin.SurfaceContribution{}
	for i := range f.installed {
		p := &f.installed[i]
		p.WorkspaceSurfaces.Protocol = plugin.ProtocolRange{Min: 1, Max: 1}
		p.WorkspaceSurfaces.RequiresHostFeatures = []string{plugin.HostFeatureIndependentProgramHomesV1}
	}
	home.Generation, home.ComponentFingerprint = 3, strings.Repeat("b", 64)
	app.Generation, app.ComponentFingerprint = 5, strings.Repeat("d", 64)
	app.ResolvedBlueprints[0].Version = 2
	app.ResolvedBlueprints = append(app.ResolvedBlueprints, plugin.ResolvedBlueprint{ID: "reaper-song", Version: 12, Template: projecttemplates.Template{
		AssistantProject: &projecttemplates.AssistantProjectDeclaration{ID: "reaper-song-team", SchemaVersion: 1, Version: 1},
	}})
	for i, bp := range app.ResolvedBlueprints {
		p := bp.Template.AssistantProject
		p.Home = projecttemplates.AssistantProjectHomeReference{ProviderPluginID: home.Name, ProgramID: "music-producer-assistant", HomeSchemaVersion: 1, MinHomeVersion: 1, MaxHomeVersion: 1}
		p.Roles = []projecttemplates.AssistantProjectRole{{ID: []string{"reaper-studio-assistant", "reaper-assistant"}[i], Label: []string{"Studio", "REAPER Assistant"}[i],
			Required: true, Primary: true, Role: "orchestrator", SystemPrompt: []string{"Suggest buffer sizes. Use fresh lookups.", "PRIVATE SONG PROMPT"}[i]}}
	}
	agents, err := store.NewFileStore(filepath.Join(t.TempDir(), "agents.json"), types.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{workspaceTaskStore: f.store, agentStore: agents, projectStaffing: projectstaffing.New(f.store, agents),
		installedPluginLister: staticPluginLister(f.installed), currentUserID: func(context.Context) (string, error) { return "local", nil }}
	h.SetSharedAgentCreator(func(_ context.Context, role workspace.AssistantProgramRoleSpec, name string, marker *agent.AssistantSetupProvenance) (bool, error) {
		err := agents.CreateAgent(name, &store.CreateAgentConfig{LLMProvider: "claude", Model: "example", SystemPrompt: role.SystemPrompt, AssistantSetup: marker})
		return err == nil, err
	})
	var calls []llm.ChatRequest
	h.SetAdviceModel(func(name, provider, model string, hire bool) (string, string, ReplyNoteChat) {
		if hire {
			provider, model = "claude", "example"
		}
		return provider, model, func(_ context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
			calls = append(calls, req)
			return &llm.ChatResponse{Content: "Try 128 samples."}, nil
		}
	}, nil)
	return h, f, &calls
}

func assistantCall(t *testing.T, h *Handler, homeID, action, review, question string, want int) map[string]any {
	t.Helper()
	method := http.MethodPost
	if action == "" {
		method = http.MethodGet
	}
	body, _ := json.Marshal(assistantAction{Action: action, Review: review, Question: question})
	code, data := catalogCall(t, h.SharedAssistant, method, "/shared-assistant", map[string]string{"workspaceID": homeID}, string(body))
	if code != want {
		t.Fatalf("%s: got %d %v want %d", action, code, data, want)
	}
	if inner, ok := data["data"].(map[string]any); ok {
		return inner
	}
	return data
}

func TestSharedAssistantIsolatedBaseBeforeAnySong(t *testing.T) {
	h, f, calls := adviceFixture(t)
	id := f.home.ID
	if err := h.agentStore.CreateAgent("REAPER Assistant", &store.CreateAgentConfig{}); err != nil {
		t.Fatal(err)
	}
	plan := assistantCall(t, h, id, "", "", "", 200)
	if plan["name"] != "REAPER Assistant 2" || plan["hired"] != false || plan["review"] == nil {
		t.Fatalf("plan: %v", plan)
	}
	if c, _ := h.projectStaffing.Consents().Read(id); c != nil {
		t.Fatal("review wrote consent")
	}
	review := plan["review"].(string)
	assistantCall(t, h, id, "ask", review, "settings?", 409)
	hired := assistantCall(t, h, id, "hire", review, "", 200)
	if hired["hired"] != true || hired["sharing"] != false || len(*calls) != 0 {
		t.Fatalf("hire: %v", hired)
	}
	assistantCall(t, h, id, "hire", review, "", 409)
	for _, text := range []string{"What buffer should I try?", "What sample rate should I use?"} {
		got := assistantCall(t, h, id, "ask", hired["review"].(string), text, 200)
		if got["name"] != hired["name"] || got["answer"] != "Try 128 samples." {
			t.Fatalf("answer: %v", got)
		}
		req := (*calls)[len(*calls)-1]
		if !req.Isolated || llm.CheckIsolatedRequest(req) != nil || len(req.Messages) != 1 || req.Messages[0].Content != text || !strings.Contains(req.SystemPrompt, "Base setup advice only") || strings.Contains(req.SystemPrompt, "PRIVATE") {
			t.Fatalf("wrong context: %+v", req)
		}
	}
	for _, question := range []string{"Which templates are listed?", "List installed plug-ins", "Show my scripts", "What’s in my catalog?"} {
		got := assistantCall(t, h, id, "ask", hired["review"].(string), question, 200)
		if got["answer"] != catalogHandoff || len(*calls) != 2 {
			t.Fatal("inventory went to the advice model", got)
		}
	}
	home, _ := f.store.Get(id)
	state := home.GetAssistantProgramState()
	if state.Hired || len(home.GetAgentInstances()) != 0 || len(state.LinkedProjectIDs) != 0 || state.GetProjectStaffingConsent().Active() {
		t.Fatal("Base hire created a role, project or grant")
	}
	f.installed[1].Enabled = false
	assistantCall(t, h, id, "ask", hired["review"].(string), "again", 409)
	if len(*calls) != 2 {
		t.Fatal("disabled provider reached model")
	}
}

func TestSharedAssistantBlocksStaleOrIncompleteReview(t *testing.T) {
	for name, change := range map[string]func(*Handler, *resourceSummaryFixture){
		"missing model": func(h *Handler, _ *resourceSummaryFixture) { h.adviceModel = nil },
		"read only":     func(_ *Handler, f *resourceSummaryFixture) { f.installed[0].Enabled = false },
		"disabled":      func(_ *Handler, f *resourceSummaryFixture) { f.installed[1].Enabled = false },
		"older studio":  func(_ *Handler, f *resourceSummaryFixture) { f.installed[1].ResolvedBlueprints[0].Version = 1 },
		"ambiguous": func(h *Handler, f *resourceSummaryFixture) {
			h.installedPluginLister = staticPluginLister(append(f.installed, f.installed[1]))
		},
		"changed team": func(_ *Handler, f *resourceSummaryFixture) {
			f.installed[1].ResolvedBlueprints[1].Template.AssistantProject.Roles[0].SystemPrompt = "changed"
		},
	} {
		t.Run(name, func(t *testing.T) {
			h, f, calls := adviceFixture(t)
			plan := assistantCall(t, h, f.home.ID, "", "", "", 200)
			change(h, f)
			assistantCall(t, h, f.home.ID, "hire", plan["review"].(string), "", 409)
			if c, _ := h.projectStaffing.Consents().Read(f.home.ID); c != nil || len(*calls) != 0 {
				t.Fatal("stale review wrote or called a model")
			}
			h.currentUserID = func(context.Context) (string, error) { return "foreign", nil }
			assistantCall(t, h, f.home.ID, "", "", "", 404)
		})
	}
}
