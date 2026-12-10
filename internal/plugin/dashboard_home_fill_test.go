package plugin

import (
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspacedashboard"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// fillManifest is a dashboard page that reads how the filling stands beside
// its projects and sheet, requiring the read's feature unless told not to.
func fillManifest(requireFeature bool) []byte {
	return dashboardOnlyManifest(func(d map[string]any) {
		d["dashboard"].(map[string]any)["reads"] = []string{"home.projects", "home.sheet", workspacedashboard.GroupHomeFill}
		d["requires_host_features"] = []string{HostFeaturePluginDashboardV1}
		if requireFeature {
			d["requires_host_features"] = []string{HostFeaturePluginDashboardV1, HostFeaturePluginDashboardHomeFillV1}
		}
	})
}

// A page that reads how the filling stands needs the feature: without it the
// manifest is refused as needing a newer host, the code a release resolver
// steps down from. This build advertises it beside every feature it had.
func TestHomeFillReadRequiresItsFeature(t *testing.T) {
	features := HostFeatures()
	if slices.Index(features, HostFeaturePluginDashboardHomeFillV1) <= slices.Index(features, HostFeaturePluginDashboardListScreenV1) {
		t.Fatalf("the fill feature is not advertised after the list feature: %v", features)
	}
	for _, kept := range []string{HostFeaturePluginDashboardV1, HostFeaturePluginDashboardHomeLabelsV1,
		HostFeaturePluginDashboardScreensV1, HostFeaturePluginDashboardListScreenV1, HostFeatureHomeSheetV1, HostFeatureProjectFactsV1} {
		if !slices.Contains(features, kept) {
			t.Fatalf("%s is no longer advertised", kept)
		}
	}
	_, err := ParseSurfaceContribution(fillManifest(false))
	if !ContributionErrorIs(err, CodeHostFeatureUnsupported) || !strings.Contains(err.Error(), HostFeaturePluginDashboardHomeFillV1) {
		t.Fatalf("without the feature: error = %v", err)
	}
	contribution, err := ParseSurfaceContribution(fillManifest(true))
	if err != nil {
		t.Fatalf("with the feature: %v", err)
	}
	if !contribution.Dashboard.UsesHomeFill() {
		t.Fatal("the dashboard does not report the read")
	}
	// The feature alone asks for nothing.
	if _, err := ParseSurfaceContribution(dashboardOnlyManifest(func(d map[string]any) {
		d["requires_host_features"] = []string{HostFeaturePluginDashboardV1, HostFeaturePluginDashboardHomeFillV1}
	})); err != nil {
		t.Fatalf("the feature without the read: %v", err)
	}
	var none *ContributedDashboard
	if none.UsesHomeFill() || (&ContributedDashboard{Reads: []string{"home.sheet"}}).UsesHomeFill() {
		t.Fatal("a dashboard without the read reports it")
	}
	if !(&ContributedDashboard{Screens: []string{workspacedashboard.ScreenHomeFill}}).UsesHomeFill() {
		t.Fatal("a dashboard that asks for the screen does not report it")
	}
}

// What an Ori from before the feature does with a release that requires it:
// the name is unknown, so the release needs a newer host and the resolver
// keeps the one before. The read beside it is never looked at.
func TestAnOriWithoutTheFillFeatureStepsDown(t *testing.T) {
	saved := hostFeatures
	t.Cleanup(func() { hostFeatures = saved })
	hostFeatures = slices.DeleteFunc(slices.Clone(saved), func(feature string) bool {
		return feature == HostFeaturePluginDashboardHomeFillV1
	})
	_, err := ParseSurfaceContribution(fillManifest(true))
	if !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("an Ori without the feature: error = %v", err)
	}
}

// Ori's question is a screen like the other two: it needs the screens feature
// and the filling's own, is granted as its one operation after the reads, and
// is disclosed under "Can ask Ori to show" in plain words.
func TestHomeFillScreenNeedsBothFeaturesAndIsDisclosed(t *testing.T) {
	manifest := func(features ...string) []byte {
		return dashboardOnlyManifest(func(d map[string]any) {
			dashboard := d["dashboard"].(map[string]any)
			dashboard["reads"] = []string{"home.projects", workspacedashboard.GroupHomeFill}
			dashboard["screens"] = []string{workspacedashboard.ScreenHomeProject, workspacedashboard.ScreenHomeFill}
			d["requires_host_features"] = features
		})
	}
	_, err := ParseSurfaceContribution(manifest(HostFeaturePluginDashboardV1, HostFeaturePluginDashboardHomeFillV1))
	if !ContributionErrorIs(err, CodeHostFeatureUnsupported) || !strings.Contains(err.Error(), HostFeaturePluginDashboardScreensV1) {
		t.Fatalf("without the screens feature: %v", err)
	}
	_, err = ParseSurfaceContribution(manifest(HostFeaturePluginDashboardV1, HostFeaturePluginDashboardScreensV1))
	if !ContributionErrorIs(err, CodeHostFeatureUnsupported) || !strings.Contains(err.Error(), HostFeaturePluginDashboardHomeFillV1) {
		t.Fatalf("without the filling's feature: %v", err)
	}
	contribution, err := ParseSurfaceContribution(manifest(HostFeaturePluginDashboardV1, HostFeaturePluginDashboardScreensV1, HostFeaturePluginDashboardHomeFillV1))
	if err != nil {
		t.Fatal(err)
	}
	installed := installedDashboardPlugin(t, true)
	installed.WorkspaceSurfaces = contribution
	registry := workspacesurface.NewRegistry()
	lifecycle := NewSurfaceLifecycle(registry, nil)
	lifecycle.SetDashboardDataRuntime(&recordingDataRuntime{})
	if err := lifecycle.RegisterInstalled(installed); err != nil {
		t.Fatal(err)
	}
	surface, _ := registry.Surface(DashboardKey("dashboard-demo"))
	want := []string{workspacedashboard.OpHomeProjectsList, workspacedashboard.OpHomeFillStatus,
		workspacedashboard.OpHomeProjectShow, workspacedashboard.OpHomeFillShow}
	if !slices.Equal(surface.Surface.OperationIDs, want) || surface.Surface.ConfirmationEnabled {
		t.Fatalf("surface operations = %v", surface.Surface.OperationIDs)
	}
	disclosure := BuildDashboardDisclosure(contribution)
	if disclosure == nil || len(disclosure.Screens) != 2 {
		t.Fatalf("disclosure = %+v", disclosure)
	}
	screen := disclosure.Screens[1]
	if screen.ID != workspacedashboard.ScreenHomeFill || screen.Label != "Filling in" ||
		!strings.Contains(screen.Detail, "Ori's own question about filling in its projects") {
		t.Fatalf("screen disclosure = %+v", screen)
	}
}

// The read is granted and disclosed like every other group: the page gets the
// one operation, and the owner is told in plain words what it says.
func TestHomeFillReadIsGrantedAndDisclosed(t *testing.T) {
	contribution, err := ParseSurfaceContribution(fillManifest(true))
	if err != nil {
		t.Fatal(err)
	}
	installed := installedDashboardPlugin(t, true)
	installed.WorkspaceSurfaces = contribution
	registry := workspacesurface.NewRegistry()
	lifecycle := NewSurfaceLifecycle(registry, nil)
	lifecycle.SetDashboardDataRuntime(&recordingDataRuntime{})
	if err := lifecycle.RegisterInstalled(installed); err != nil {
		t.Fatal(err)
	}
	surface, _ := registry.Surface(DashboardKey("dashboard-demo"))
	want := []string{workspacedashboard.OpHomeProjectsList, workspacedashboard.OpHomeSheetRows, workspacedashboard.OpHomeFillStatus}
	if !slices.Equal(surface.Surface.OperationIDs, want) || surface.Surface.ConfirmationEnabled {
		t.Fatalf("surface operations = %v confirmation=%v", surface.Surface.OperationIDs, surface.Surface.ConfirmationEnabled)
	}
	disclosure := BuildDashboardDisclosure(contribution)
	if disclosure == nil || len(disclosure.Reads) != 3 {
		t.Fatalf("disclosure = %+v", disclosure)
	}
	fill := disclosure.Reads[2]
	if fill.ID != workspacedashboard.GroupHomeFill || fill.Label != "Filling in" ||
		!strings.Contains(fill.Detail, "how many projects are not filled in yet") ||
		!strings.Contains(fill.Detail, "whether filling them in needs you first") {
		t.Fatalf("fill disclosure = %+v", fill)
	}
}
