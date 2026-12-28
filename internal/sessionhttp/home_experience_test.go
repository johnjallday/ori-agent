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
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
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
	// The Map's card and the lead's chip learn that this Overview asks, so
	// neither asks again (music-base-active-songs).
	setup := func() string {
		response := httptest.NewRecorder()
		handler.GetAssistantLibraryBaseSetup(response, assistantProgramRequest(http.MethodGet, "/library/base-setup", station.ID, ""))
		return response.Body.String()
	}
	if body := setup(); !strings.Contains(body, `"overview":true`) {
		t.Fatalf("set-up view without the Overview flag: %.200s", body)
	}
	// The Map and the outer badge read the summary: no songs to put on the map
	// are counted on such a Base.
	summary := func() string {
		response := httptest.NewRecorder()
		handler.GetAssistantLibrarySummary(response, assistantProgramRequest(http.MethodGet, "/library/summary", station.ID, ""))
		return response.Body.String()
	}
	if body := summary(); !strings.Contains(body, `"overview":true`) {
		t.Fatalf("summary without the Overview flag: %.200s", body)
	}
	disabled := record
	disabled.Enabled = false
	assign(disabled)
	if handler.HasHomeExperience(saved) {
		t.Fatal("disabled provider kept setup destination")
	}
	fallback()
	if body := setup(); strings.Contains(body, `"overview":true`) {
		t.Fatalf("a Base without its Overview silenced the Map's card: %.200s", body)
	}
	if body := summary(); strings.Contains(body, `"overview":true`) {
		t.Fatalf("a Base without its Overview stopped counting: %.200s", body)
	}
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

// The Overview's one line about reading song details: the question only while
// nothing was answered, then how the newest request stands.
func TestHomeDetailsIsOneStandingNeverAnOfferAfterAnAnswer(t *testing.T) {
	question := &libraryFillQuestion{Rows: 7, ReaderName: "REAPER", NotRead: []libraryFormatCount{{Name: "Logic Pro", Count: 1}}}
	if got := homeDetails(nil, nil); got != nil {
		t.Fatalf("nothing to ask: %+v", got)
	}
	if got := homeDetails(nil, question); got == nil || got.State != homeDetailsOffer || got.Rows != 7 || got.Reader != "REAPER" || len(got.NotRead) != 1 {
		t.Fatalf("offer: %+v", got)
	}
	if got := homeDetails(&projectlibrary.FillStatus{Unfilled: 3}, question); got != nil {
		t.Fatalf("an answered Base was offered again: %+v", got)
	}
	running := &projectlibrary.FillRequest{State: projectlibrary.FillWorking, Rows: 7, FillerName: "REAPER Assistant"}
	if got := homeDetails(&projectlibrary.FillStatus{Request: running}, nil); got.State != homeDetailsReading || got.Rows != 7 || got.Filler != "REAPER Assistant" {
		t.Fatalf("reading: %+v", got)
	}
	done := &projectlibrary.FillRequest{State: projectlibrary.FillCompleted, Rows: 7, Counts: projectlibrary.FillCounts{Filled: 6, Unreadable: 1}}
	if got := homeDetails(&projectlibrary.FillStatus{Request: done}, nil); got.State != homeDetailsRead || got.Read != 6 {
		t.Fatalf("read: %+v", got)
	}
	stopped := &projectlibrary.FillRequest{State: "failed", Rows: 7, Reason: "restarted"}
	if got := homeDetails(&projectlibrary.FillStatus{Request: stopped}, nil); got.State != homeDetailsStopped {
		t.Fatalf("stopped: %+v", got)
	}
}

func TestHomeExperienceStudioSummaryIsConfirmedOnly(t *testing.T) {
	at := time.Now()
	profile := &workspace.HomeProfile{
		MainApp:     &workspace.HomeProfileMainApp{ID: "logic-pro", ConfirmedAt: &at},
		Apps:        []workspace.HomeProfileApp{{ID: "logic-pro", Name: "Logic Pro", Detected: true}, {Name: "Other", ConfirmedAt: &at}, {Name: "Hidden", ConfirmedAt: &at, Hidden: true}, {Name: "Detected", Detected: true}},
		StudioDraft: &workspace.StudioDraft{Goal: &workspace.StudioGoal{Text: "private"}},
		Studio:      &workspace.StudioPreferences{Templates: workspace.StudioTemplates{Mode: "preferred", Picks: []workspace.StudioPick{{Use: "private"}}}, Location: "private", Goal: workspace.StudioGoal{Text: "Finish arrangement"}},
		Defaults:    &workspace.HomeProfileDefaults{TempoBPM: 96, ConfirmedAt: &at},
	}
	if confirmedStudio(profile) != nil || confirmedStudio(nil) != nil {
		t.Fatal("incomplete setup surfaced")
	}
	profile.StudioDraft = nil
	recap := confirmedStudio(profile)
	if recap.Main != "Logic Pro" || len(recap.Others) != 1 || recap.Others[0] != "Other" || recap.Tempo != 96 || recap.Goal != "Finish arrangement" {
		t.Fatalf("%+v", recap)
	}
	raw, err := json.Marshal(recap)
	if err != nil || strings.Contains(string(raw), "private") {
		t.Fatalf("%s %v", raw, err)
	}
}

func TestHomeExperienceStudioDirectionRespectsMapRecovery(t *testing.T) {
	state := &workspace.AssistantProgramState{}
	for _, stage := range []string{baseSetupStart, "listing"} {
		if studioDirection(state, stage) != "map" {
			t.Fatalf("%s must finish on Map", stage)
		}
	}
	for _, stage := range []string{"", baseSetupResult} {
		if studioDirection(state, stage) != "start" {
			t.Fatalf("no need for Map at %q", stage)
		}
	}
}
