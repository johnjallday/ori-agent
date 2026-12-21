package folderdigest

import (
	"slices"
	"testing"
)

func TestProjectAppIsExactReviewedHostMetadata(t *testing.T) {
	a, ok := ProjectAppForHome("music-project-management", "music-producer-assistant")
	if !ok || a.Name != "REAPER" || a.Format != "reaper" || a.BlueprintID != "reaper-song" || a.ReaderPluginID != "reaper-plugin" || a.ServiceID != "reaper-service" || a.HomeSince != "0.6.0" || a.ReaderSince != "0.13.0" || a.BlueprintSince != 11 || a.ProjectRole != "reaper-assistant" || a.ManagerRole != "portfolio_manager" {
		t.Fatalf("wrong runtime policy: %+v", a)
	}
	if _, ok := ProjectAppForHome(a.HomePluginID, "other-program"); ok {
		t.Fatal("wrong program matched")
	}
	if _, ok := ProjectAppForHome("other-provider", a.ProgramID); ok {
		t.Fatal("wrong Home provider matched")
	}
	if _, ok := ProjectAppForReader("other-plugin"); ok {
		t.Fatal("unreviewed reader matched")
	}
	if !a.AcceptsFile("Song.RPP") || !IsTargetedProjectFile("Song.RPP") || a.AcceptsFile("Song.rpp.bak") || IsTargetedProjectFile("recognized-but-not-targetable.als") {
		t.Fatal("wrong attachment formats")
	}
	a.Bundles[0] = "Other.app"
	b, ok := ProjectAppForReader(a.ReaderPluginID)
	if !ok || !slices.Equal(b.Bundles, []string{"REAPER.app", "REAPER64.app"}) || b.BundleID != "com.cockos.reaper" || b.TeamID != "Y3T58622SG" {
		t.Fatal("lost reviewed app identity")
	}
}

func TestSharedAssistantUsesOnlyTheReviewedPair(t *testing.T) {
	spec, ok := SharedAssistantForHome("music-project-management", "music-producer-assistant")
	if !ok || spec.PluginID != "reaper-plugin" || spec.Name != "REAPER" ||
		spec.Project != (AssistantSeat{"reaper-song", 12, "reaper-song-team", "reaper-assistant"}) ||
		spec.Catalog != (AssistantSeat{"reaper-studio", 2, "reaper-studio-team", "reaper-studio-assistant"}) {
		t.Fatalf("wrong seat identities: %+v", spec)
	}
	if byApp, ok := SharedAssistantForReader(spec.PluginID); !ok || byApp != spec {
		t.Fatal("project and Home disagree")
	}
	if _, ok := SharedAssistantForHome(spec.HomePluginID, "another-program"); ok {
		t.Fatal("shared across programs")
	}
	if _, ok := SharedAssistantForReader("another-plugin"); ok {
		t.Fatal("shared with another reader")
	}
	app, _ := ProjectAppForReader(spec.PluginID)
	app.assistant.Catalog.RoleID = app.ProjectRole
	if _, ok := app.sharedAssistant(); ok {
		t.Fatal("same role accepted in two contexts")
	}
}

func TestProjectAppSelectionIsDrivenByOneToolRow(t *testing.T) {
	row := CapabilityRow{Blueprint: ShapeBlueprint{BlueprintID: "drawing"}, Offer: &CapabilityOffer{ProjectExtensions: []string{".draw"}},
		Markers: []Marker{{Kind: MarkerGlob, Name: "*.draw", ProjectFormat: "drawing"}},
		Tools: []Tool{{Match: ToolByExtension, Value: ".draw", ToolName: "Sketch Fixture", AppBundles: []string{"Sketch.app"}, resume: resumePolicy{
			HomePluginID: "art-home", ProgramID: "portfolio", ManagerRole: "curator", HomeSince: "1.0.0", ReaderPluginID: "sketch-plugin", ServiceID: "sketch-reader", ProjectRole: "illustrator", ReaderSince: "1.1.0", BlueprintSince: 2, BundleID: "example.sketch", TeamID: "TESTTEAM01"}}}}
	match := func(a ProjectApp) bool { return a.HomePluginID == "art-home" && a.ProgramID == "portfolio" }
	a, ok := selectProjectApp([]CapabilityRow{row}, match)
	if !ok || !a.AcceptsFile("Ink.DRAW") || a.AcceptsFile("song.rpp") || a.RecentSource() != "Sketch Fixture’s last-written Recent Projects list" || a.RecentPanelID() != "drawing-recent-projects" {
		t.Fatal("another reviewed app could not use the same path")
	}
	if _, ok := a.sharedAssistant(); ok {
		t.Fatal("recognition and a reader implicitly enabled shared staffing")
	}
	if _, ok := selectProjectApp([]CapabilityRow{row, row}, match); ok {
		t.Fatal("ambiguous binding accepted")
	}
	row.Tools[0].resume.TeamID = ""
	if _, ok := selectProjectApp([]CapabilityRow{row}, match); ok {
		t.Fatal("an incomplete signing identity was accepted")
	}
}
