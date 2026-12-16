package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestHomeExperienceOnlyServesThePinnedOwnersNativeView(t *testing.T) {
	handler, store, station := songDetailsHome(t)
	current := func() *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		handler.GetHomeExperience(response, assistantProgramRequest(http.MethodGet, "/experience", station.ID, ""))
		return response
	}
	fallback := func() {
		t.Helper()
		r := current()
		if r.Code != 200 || !strings.Contains(r.Body.String(), `"experience":null`) {
			t.Fatalf("generic fallback: %d %.200s", r.Code, r.Body.String())
		}
	}
	fallback()
	fixture, err := plugin.Load("../plugin/testdata/writing-base", "", plugin.FormatClaude)
	if err != nil {
		t.Fatal(err)
	}
	installed, err := handler.installedPluginLister.List()
	if err != nil {
		t.Fatal(err)
	}
	record := installed[0]
	record.InstallDir = fixture.InstallDir
	c := record.WorkspaceSurfaces
	c.RequiresHostFeatures = fixture.WorkspaceSurfaces.RequiresHostFeatures
	home := &c.AssistantProgramHomes[0]
	home.Experience = fixture.WorkspaceSurfaces.AssistantProgramHomes[0].Experience
	assign := func(record plugin.InstalledPlugin) {
		handler.SetInstalledPluginLister(assistantInstalledPluginLister{installed: []plugin.InstalledPlugin{record}})
	}
	assign(record)
	fallback()
	if err := store.Update(station.ID, func(ws *workspace.Workspace) error {
		ws.Kind = "group"
		state := ws.GetAssistantProgramState()
		state.HomeProvider.DeclarationDigest = projecttemplates.AssistantProgramHomeDigest(*home)
		ws.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	saved, err := store.Get(station.ID)
	if err != nil || !handler.HasHomeExperience(saved) {
		t.Fatalf("expected Overview after setup: %v", err)
	}
	r := current()
	var body struct {
		Experience *homeExperienceView `json:"experience"`
	}
	if err := json.Unmarshal(r.Body.Bytes(), &body); err != nil || body.Experience == nil || body.Experience.Artwork == "" || body.Experience.Overview.Active != "Active drafts" || body.Experience.WorkspaceID != station.ID || !strings.Contains(r.Header().Get("Cache-Control"), "no-store") {
		t.Fatalf("owner view: %d %.200s, %v", r.Code, r.Body.String(), err)
	}
	for _, secret := range []string{"system_prompt", "artwork/paper.png", "install_dir", "requires_host_features", "setup_intro"} {
		if strings.Contains(r.Body.String(), secret) {
			t.Errorf("leaked %s", secret)
		}
	}
	disabled := record
	disabled.Enabled = false
	assign(disabled)
	if handler.HasHomeExperience(saved) {
		t.Fatal("disabled provider kept setup destination")
	}
	fallback()
	newer := record
	newer.InstalledAt = time.Now().Add(time.Hour)
	assign(newer)
	fallback()
	assign(record)
	handler.currentUserID = func(context.Context) (string, error) { return "elsewhere", nil }
	if r := current(); r.Code != 404 || strings.Contains(r.Body.String(), "Active drafts") {
		t.Fatalf("foreign owner: %d", r.Code)
	}
}
