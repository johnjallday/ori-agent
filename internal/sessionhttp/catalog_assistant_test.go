package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectstaffing"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func studioFixture(t *testing.T) (*Handler, *resourceSummaryFixture, string, *[]llm.ChatRequest) {
	t.Helper()
	h, f, calls := adviceFixture(t)
	app := &f.installed[1]
	app.WorkspaceSurfaces.ResourceCatalog = catalogContractFile(t, "declaration.valid.json")
	app.ResolvedArtifacts = []plugin.ResolvedArtifact{{ServiceID: "reaper-service", Available: true}}
	wireFixtureCatalog(t, h)
	return h, f, f.linkStudio(t).ID, calls
}

func studioCall(t *testing.T, h *Handler, id, action, review, question string, want int) map[string]any {
	t.Helper()
	method := http.MethodPost
	if action == "" {
		method = http.MethodGet
	}
	body, _ := json.Marshal(assistantAction{Action: action, Review: review, Question: question})
	code, data := catalogCall(t, h.CatalogAssistant, method, "/assistant", map[string]string{"workspaceID": id}, string(body))
	if code != want {
		t.Fatalf("%s: got %d %v want %d", action, code, data, want)
	}
	if inner, ok := data["data"].(map[string]any); ok {
		return inner
	}
	return data
}

func TestCatalogAssistantReviewedSetup(t *testing.T) {
	for _, order := range []string{"studio-first", "base-first"} {
		t.Run(order, func(t *testing.T) {
			h, f, id, calls := studioFixture(t)
			if order == "base-first" {
				review := assistantCall(t, h, f.home.ID, "", "", "", 200)
				assistantCall(t, h, f.home.ID, "hire", review["review"].(string), "", 200)
			}
			plan := studioCall(t, h, id, "", "", "", 200)
			if plan["assigned"] != false || plan["hired"] != (order == "base-first") || plan["name"] != "REAPER Assistant" {
				t.Fatal(plan)
			}
			old := plan["review"].(string)
			studioCall(t, h, id, "ask", old, "Which templates?", 409)
			ws, _ := f.store.Get(id)
			if len(ws.GetAgentInstances()) != 0 {
				t.Fatal("review staffed the Studio")
			}
			assigned := studioCall(t, h, id, "assign", old, "", 200)
			if assigned["assigned"] != true || assigned["hired"] != true || assigned["sharing"] != false || assigned["name"] != plan["name"] {
				t.Fatal(assigned)
			}
			studioCall(t, h, id, "assign", old, "", 409)
			h.projectStaffing = projectstaffing.New(f.store, h.agentStore)
			fresh := studioCall(t, h, id, "", "", "", 200)
			if fresh["review"] != assigned["review"] {
				t.Fatal("assignment not stable across restart", fresh)
			}
			name := fresh["name"].(string)
			ws, _ = f.store.Get(id)
			if len(ws.GetAgentInstances()) != 1 || ws.EntryAgentName() != name || !workspace.CatalogOnlyRuntime(f.store, id, name, h.agentStore) || workspace.CatalogOnlyRuntime(f.store, f.home.ID, name, h.agentStore) {
				t.Fatal("incorrect attachment")
			}
			local, ok, err := f.store.GetWorkspaceAgent(id, name)
			if err != nil || !ok || strings.Contains(local.Settings.SystemPrompt, "PRIVATE") || !strings.Contains(local.Settings.SystemPrompt, "lookups") {
				t.Fatal("missing or unsafe Studio copy")
			}
			base := assistantCall(t, h, f.home.ID, "", "", "", 200)
			if base["name"] != name || base["hired"] != true || base["sharing"] != false {
				t.Fatal(base)
			}
			view, err := h.ResourceCatalogs().Overview("local", id)
			if err != nil || view.Approved || len(*calls) != 0 {
				t.Fatal("unexpected grant or call", err)
			}
			answer := studioCall(t, h, id, "ask", fresh["review"].(string), "Which templates?", 200)
			if !strings.Contains(answer["answer"].(string), "No approved") || len(*calls) != 0 {
				t.Fatal(answer)
			}
		})
	}
}

func approveStudioTemplate(t *testing.T, h *Handler, id string) {
	t.Helper()
	path := map[string]string{"workspaceID": id}
	_, review := catalogCall(t, h.ReviewResourceCatalogSources, "POST", "/review", path, `{}`)
	commit, _ := json.Marshal(map[string]any{"review_token": review["review_token"], "idempotency_key": "approve-template", "source_ids": []string{"project_templates"}})
	code, started := catalogCall(t, h.CommitResourceCatalogSources, "POST", "/commit", path, string(commit))
	if code != 200 {
		t.Fatal(started)
	}
	path["operationID"] = started["operation"].(map[string]any)["id"].(string)
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); {
		_, polled := catalogCall(t, h.GetResourceCatalogInspection, "GET", "/inspection", path, "")
		if polled["operation"].(map[string]any)["state"] == "published" {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("did not publish")
}

func TestCatalogAssistantLookupIsCitedIsolatedAndRevocable(t *testing.T) {
	h, f, id, _ := studioFixture(t)
	plan := studioCall(t, h, id, "", "", "", 200)
	assigned := studioCall(t, h, id, "assign", plan["review"].(string), "", 200)
	approveStudioTemplate(t, h, id)
	h.adviceModel = func(_, p, m string, _ bool) (string, string, ReplyNoteChat) {
		return p, m, func(_ context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
			if !req.Isolated || llm.CheckIsolatedRequest(req) != nil || len(req.Messages) != 1 || req.Messages[0].Content != "Which templates?" || strings.Contains(req.SystemPrompt, "PRIVATE") || !strings.Contains(req.SystemPrompt, "Current context: Studio") {
				t.Fatal("wrong context")
			}
			return &llm.ChatResponse{Content: `{"category":"templates"}`}, nil
		}
	}
	ask := func() string {
		data, _ := json.Marshal(studioCall(t, h, id, "ask", assigned["review"].(string), "Which templates?", 200))
		return string(data)
	}
	if got := ask(); !strings.Contains(got, `"name":"One"`) || !strings.Contains(got, "/catalog?entry=") || !strings.Contains(got, "not_inspected") {
		t.Fatal(got)
	}
	s := h.ResourceCatalogs()
	withdraw, err := s.ReviewWithdraw("local", id, "project_templates")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.CommitWithdraw("local", id, withdraw.Token); err != nil {
		t.Fatal(err)
	}
	if got := ask(); strings.Contains(got, "/catalog?entry=") {
		t.Fatal(got)
	}
	f.installed[1].Enabled = false
	studioCall(t, h, id, "ask", assigned["review"].(string), "Which templates?", 409)
}

func TestCatalogEvidenceKeepsAnIndependentProviderSeparate(t *testing.T) {
	h, f, _ := adviceFixture(t)
	state := f.home.GetAssistantProgramState()
	pair, ok := installedAssistantPair(f.installed, state.HomeProvider)
	if !ok {
		t.Fatal("missing baseline pair")
	}
	// A different provider offers identically named teams. The Home really
	// accepts this provider. It can use its own catalog, not the shared hire.
	const other = "independent-reader"
	f.installed[1].Name = other
	declaration := &f.installed[0].WorkspaceSurfaces.AssistantProgramHomes[0]
	for i := range declaration.AllowedProjectAttachments {
		declaration.AllowedProjectAttachments[i].ProviderPluginID = other
	}
	state.HomeProvider.DeclarationDigest = projecttemplates.AssistantProgramHomeDigest(*declaration)
	f.home.SetAssistantProgramState(state)
	child := func(id string, pin workspace.AssistantProjectProviderOwner, role workspace.AssistantProgramRoleSpec) *workspace.Workspace {
		pin.PluginID = other
		ws := &workspace.Workspace{ID: id}
		ws.SetAssistantProjectLink(&workspace.AssistantProjectLink{
			ID: workspace.AssistantProjectLinkID(f.home.ID, id), StationWorkspaceID: f.home.ID, Key: state.Key,
			HomeProvider: state.HomeProvider, ProjectProvider: &pin, ProjectRoles: []workspace.AssistantProgramRoleSpec{role},
		})
		return ws
	}
	studio := child("resource", pair.studio, pair.studioRole)
	project := child("project", pair.song, pair.songRole)
	if !h.catalogLookupEvidence(f.home, studio, studio) || !h.catalogLookupEvidence(f.home, project, studio) {
		t.Fatal("the independent team's own exact declarations were rejected")
	}
	if _, ok := installedAssistantPair(f.installed, state.HomeProvider); ok || workspace.SeparateCatalogAssignment(studio.GetAssistantProjectLink()) {
		t.Fatal("a matching blueprint name enabled shared staffing")
	}
	link := project.GetAssistantProjectLink()
	link.ProjectProvider = &pair.song
	project.SetAssistantProjectLink(link)
	if h.catalogLookupEvidence(f.home, project, studio) {
		t.Fatal("a different provider gained catalog access")
	}
	link = studio.GetAssistantProjectLink()
	link.ProjectBindings.Bindings = []workspace.AssistantRoleBinding{{CatalogHireID: "borrowed"}}
	studio.SetAssistantProjectLink(link)
	if h.catalogLookupEvidence(f.home, studio, studio) {
		t.Fatal("an independent team accepted a shared seat")
	}
}

func TestCatalogFilterNoModelOperations(t *testing.T) {
	if q, ok := catalogFilter("```json\n{\"category\":\"templates\"}\n```"); !ok || q.Category != "templates" {
		t.Fatal("code-fenced search")
	}
	for _, bad := range []string{`{}`, `{"category":"templates","path":"/"}`, `{"category":"scripts","workspace_id":"other"}`, `{"category":"all"} {}`, `{"category":"settings"}`, `{"category":"templates","action":"inspect"}`} {
		if _, ok := catalogFilter(bad); ok {
			t.Fatal(bad)
		}
	}
}
