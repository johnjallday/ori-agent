package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/internal/economy"
	"github.com/johnjallday/ori-agent/internal/progression"
	"github.com/johnjallday/ori-agent/internal/userprofile"
)

func postReviewedTools(t *testing.T, handler http.Handler, body string) {
	t.Helper()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/onboarding/preferred-tools", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("preferred tools status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func hqPanelQuestStatus(builder *ServerBuilder, id string) progression.QuestStatus {
	for _, mission := range builder.progressionEngine.Status().Missions {
		if mission.ID == id {
			return mission.Status
		}
	}
	return ""
}

// Scan recent apps completes when the reviewed choice is saved, "Save none"
// included, and pays 3 Craft once (quests-one-list FR8, FR11). Driven through
// the real builder's route, so a hook bound before its handler exists, or to
// the wrong one, fails here.
func TestScanRecentApps_RealBuilderCompletesFromTheSavedReview(t *testing.T) {
	builder, handler := newDailyBriefTestServer(t)
	engine := builder.progressionEngine
	if engine == nil || builder.economyService == nil || !builder.economyService.Available() {
		t.Fatal("expected progression and the economy to be wired")
	}

	// An ordinary add of preferred tools is not the scan's review.
	postReviewedTools(t, handler, `{"names":["Figma"]}`)
	if engine.HasCompleted(progression.ScanRecentAppsQuestID) {
		t.Fatal("an ordinary preferred-tools add completed the scan quest")
	}

	before := craftBalance(t, builder)
	postReviewedTools(t, handler, `{"names":[],"review":"recent-use"}`)
	if !engine.HasCompleted(progression.ScanRecentAppsQuestID) {
		t.Fatal("Save none did not complete Scan recent apps")
	}
	if got := craftBalance(t, builder) - before; got != economy.CraftPerSmallQuest {
		t.Fatalf("the quest paid %d Craft, want %d", got, economy.CraftPerSmallQuest)
	}
	// Saving the choice again pays nothing.
	postReviewedTools(t, handler, `{"names":["REAPER"],"review":"recent-use"}`)
	if got := craftBalance(t, builder) - before; got != economy.CraftPerSmallQuest {
		t.Fatalf("a second save paid again: %d Craft", got)
	}
}

// Add weather to your Daily Brief completes when weather is turned on in the
// brief and pays once; "Not now" on the invitation puts it off instead (FR12).
// The hooks are on the real builder's brief service.
func TestAddWeather_RealBuilderCompletesFromTheSavedWeather(t *testing.T) {
	builder, handler := newDailyBriefTestServer(t)
	engine := builder.progressionEngine
	if rec := postMeetAssistantHire(t, handler); rec.Code != http.StatusCreated {
		t.Fatalf("hire status=%d body=%s", rec.Code, rec.Body.String())
	}
	state := activateTestRelationshipWithHQ(t, builder, handler, userprofile.LocalUserID)
	ctx := context.Background()

	if _, err := builder.dailyBriefService.DismissWeatherInvitation(ctx, state.HQWorkspaceID); err != nil {
		t.Fatal(err)
	}
	if got := hqPanelQuestStatus(builder, progression.AddWeatherQuestID); got != progression.StatusSkipped && got != "" {
		t.Fatalf("Not now left the weather quest %q, want put off", got)
	}
	if engine.HasCompleted(progression.AddWeatherQuestID) {
		t.Fatal("Not now completed the weather quest")
	}

	before := craftBalance(t, builder)
	choice := dailybrief.WeatherConfig{
		WorkspaceID: state.HQWorkspaceID, Enabled: true, Mode: dailybrief.WeatherModeDaily,
		Place: &dailybrief.WeatherPlace{Label: "Lisbon, Portugal", Latitude: 38.72, Longitude: -9.14, Timezone: "Europe/Lisbon", CountryCode: "PT"},
	}
	if _, err := builder.dailyBriefService.SaveWeather(ctx, choice); err != nil {
		t.Fatal(err)
	}
	if !engine.HasCompleted(progression.AddWeatherQuestID) {
		t.Fatal("turning weather on did not complete Add weather to your Daily Brief")
	}
	if got := craftBalance(t, builder) - before; got != economy.CraftPerSmallQuest {
		t.Fatalf("the quest paid %d Craft, want %d", got, economy.CraftPerSmallQuest)
	}
	if _, err := builder.dailyBriefService.SaveWeather(ctx, choice); err != nil {
		t.Fatal(err)
	}
	if got := craftBalance(t, builder) - before; got != economy.CraftPerSmallQuest {
		t.Fatalf("saving the weather again paid again: %d Craft", got)
	}
}

// An install whose brief already had weather on when the quest arrived is
// grandfathered silently (FR9): the startup snapshot reads the HQ's brief.
func TestAddWeather_SnapshotReadsTheHQBrief(t *testing.T) {
	builder, handler := newDailyBriefTestServer(t)
	if rec := postMeetAssistantHire(t, handler); rec.Code != http.StatusCreated {
		t.Fatalf("hire status=%d body=%s", rec.Code, rec.Body.String())
	}
	state := activateTestRelationshipWithHQ(t, builder, handler, userprofile.LocalUserID)
	if builder.scanProgression().BriefWeatherOn {
		t.Fatal("a brief with no weather reads as weather on")
	}
	// Saved as an install from before the quest did: with no hook listening.
	builder.dailyBriefService.SetOnWeatherEnabled(nil)
	choice := dailybrief.WeatherConfig{
		WorkspaceID: state.HQWorkspaceID, Enabled: true, Mode: dailybrief.WeatherModeDaily,
		Place: &dailybrief.WeatherPlace{Label: "Lisbon, Portugal", Latitude: 38.72, Longitude: -9.14, Timezone: "Europe/Lisbon", CountryCode: "PT"},
	}
	if _, err := builder.dailyBriefService.SaveWeather(context.Background(), choice); err != nil {
		t.Fatal(err)
	}
	if builder.progressionEngine.HasCompleted(progression.AddWeatherQuestID) {
		t.Fatal("precondition: no hook should have completed the quest")
	}
	if !builder.scanProgression().BriefWeatherOn {
		t.Fatal("the snapshot does not see the HQ brief's weather")
	}
}
