package plugin

import (
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspacedashboard"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// labelsManifest is a dashboard page that reads the Home's tags and groups
// beside its projects, requiring the read's own feature unless told not to.
func labelsManifest(requireFeature bool) []byte {
	return dashboardOnlyManifest(func(d map[string]any) {
		d["dashboard"].(map[string]any)["reads"] = []string{"home.projects", workspacedashboard.GroupHomeLabels}
		if requireFeature {
			d["requires_host_features"] = []string{HostFeaturePluginDashboardV1, HostFeaturePluginDashboardHomeLabelsV1}
		}
	})
}

// A project's tags and the folder it is grouped under are the owner's own
// words, so the read has a host feature of its own. A page that reads it
// without requiring the feature is refused as a feature the host lacks: that
// is the code a release resolver steps down from, and an Ori from before the
// read refuses the feature's name the same way.
func TestHomeLabelsReadRequiresItsFeature(t *testing.T) {
	if !slices.Contains(HostFeatures(), HostFeaturePluginDashboardHomeLabelsV1) {
		t.Fatal("this build does not advertise the feature")
	}
	_, err := ParseSurfaceContribution(labelsManifest(false))
	if !ContributionErrorIs(err, CodeHostFeatureUnsupported) || !strings.Contains(err.Error(), HostFeaturePluginDashboardHomeLabelsV1) {
		t.Fatalf("without the feature: error = %v", err)
	}
	contribution, err := ParseSurfaceContribution(labelsManifest(true))
	if err != nil {
		t.Fatalf("with the feature: %v", err)
	}
	if !contribution.Dashboard.ReadsHomeLabels() {
		t.Fatal("the dashboard does not report the read")
	}
	// The feature alone asks for nothing: a page that does not read the group
	// may still require it.
	if _, err := ParseSurfaceContribution(dashboardOnlyManifest(func(d map[string]any) {
		d["requires_host_features"] = []string{HostFeaturePluginDashboardV1, HostFeaturePluginDashboardHomeLabelsV1}
	})); err != nil {
		t.Fatalf("the feature without the read: %v", err)
	}
	var none *ContributedDashboard
	if none.ReadsHomeLabels() || (&ContributedDashboard{Reads: []string{"home.projects"}}).ReadsHomeLabels() {
		t.Fatal("a dashboard without the read reports it")
	}
}

// What an Ori from before the read does with a release that reads it: it knows
// neither the feature's name nor the data group. The feature is refused first,
// as a feature the host lacks, so the resolver steps down to the release
// before; the unknown group alone would reject the release outright. A
// made-up feature and group stand in for the two this build now knows.
func TestAnUnknownFeatureIsRefusedBeforeAnUnknownDataGroup(t *testing.T) {
	manifest := func(features ...string) []byte {
		return dashboardOnlyManifest(func(d map[string]any) {
			d["dashboard"].(map[string]any)["reads"] = []string{"home.projects", "home.not_yet"}
			d["requires_host_features"] = features
		})
	}
	_, err := ParseSurfaceContribution(manifest(HostFeaturePluginDashboardV1, "plugin_dashboard_not_yet_v1"))
	if !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("an unknown feature beside an unknown group: error = %v", err)
	}
	_, err = ParseSurfaceContribution(manifest(HostFeaturePluginDashboardV1))
	if err == nil || ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("an unknown group alone: error = %v", err)
	}
}

// The read is granted and disclosed like every other group: the page gets the
// one operation, and the owner is told in plain words that it is their tags
// and folder names.
func TestHomeLabelsReadIsGrantedAndDisclosed(t *testing.T) {
	contribution, err := ParseSurfaceContribution(labelsManifest(true))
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
	want := []string{workspacedashboard.OpHomeProjectsList, workspacedashboard.OpHomeLabelsRows}
	if !slices.Equal(surface.Surface.OperationIDs, want) || surface.Surface.ConfirmationEnabled {
		t.Fatalf("surface operations = %v confirmation=%v", surface.Surface.OperationIDs, surface.Surface.ConfirmationEnabled)
	}

	disclosure := BuildDashboardDisclosure(contribution)
	if disclosure == nil || len(disclosure.Reads) != 2 {
		t.Fatalf("disclosure = %+v", disclosure)
	}
	labels := disclosure.Reads[1]
	if labels.ID != workspacedashboard.GroupHomeLabels || labels.Label != "Tags and groups" ||
		!strings.Contains(labels.Detail, "the tags you gave each project") ||
		!strings.Contains(labels.Detail, "the name of the folder it is grouped under") {
		t.Fatalf("labels disclosure = %+v", labels)
	}
	group, ok := workspacedashboard.LookupDataGroup(workspacedashboard.GroupHomeLabels)
	if !ok || !group.HomeOnly || !slices.Equal(group.Operations, []string{workspacedashboard.OpHomeLabelsRows}) {
		t.Fatalf("group = %+v", group)
	}
}
