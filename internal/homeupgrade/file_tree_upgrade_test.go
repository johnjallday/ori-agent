package homeupgrade

import (
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

func keptSheet() *homesheet.Declaration {
	low, high := 1.0, 960.0
	return &homesheet.Declaration{SchemaVersion: 1, Columns: []homesheet.Column{
		{ID: "tempo_bpm", Type: homesheet.TypeNumber, Limits: &homesheet.Limits{Min: &low, Max: &high}, ConsentGroup: homesheet.GroupDetails}}}
}

func songTree(columns ...plugin.DashboardTreeColumn) *plugin.ContributedDashboard {
	return &plugin.ContributedDashboard{FileTree: &plugin.DashboardFileTree{
		Columns: columns, Sort: &plugin.DashboardTreeSort{Column: plugin.TreeColumnLastSaved, Direction: plugin.TreeSortDescending}}}
}

var (
	lastSavedColumn = plugin.DashboardTreeColumn{ID: plugin.TreeColumnLastSaved, Label: "Last saved"}
	tempoColumn     = plugin.DashboardTreeColumn{ID: "tempo_bpm", Label: "Tempo"}
)

// home-song-tree R7: a release that adds a declared file tree, and starts
// requiring plugin_dashboard_tree_v1 for it, is accepted in one review, both
// for a Home whose declaration does not change (a Home on 0.7.0) and for one
// that also gains its default name and its sheet (a Home on 0.5.0). The Homes
// move exactly as for a guidance-only release.
func TestAFileTreeReleaseIsAcceptedFromEitherOlderHome(t *testing.T) {
	for name, mutate := range map[string]func(h *harness){
		"declaration unchanged (0.7.0)": func(h *harness) {
			next := h.plugins.next.WorkspaceSurfaces
			next.AssistantProgramHomes[0] = projecttemplates.CloneAssistantProgramHome(h.plugins.installed.WorkspaceSurfaces.AssistantProgramHomes[0])
			next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeaturePluginDashboardTreeV1)
			next.Dashboard = songTree(lastSavedColumn)
		},
		"with a default name and a sheet (0.5.0)": func(h *harness) {
			next := h.plugins.next.WorkspaceSurfaces
			next.AssistantProgramHomes[0].DefaultHomeName = "Music Production"
			next.AssistantProgramHomes[0].ProjectSheet = keptSheet()
			next.RequiresHostFeatures = append(next.RequiresHostFeatures,
				plugin.HostFeatureHomeCreationNameV1, plugin.HostFeatureHomeSheetV1, plugin.HostFeaturePluginDashboardTreeV1)
			next.Dashboard = songTree(lastSavedColumn, tempoColumn)
		},
		// Install lets a tree also require the page feature; so does the review.
		"also requiring the page feature": func(h *harness) {
			next := h.plugins.next.WorkspaceSurfaces
			next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeaturePluginDashboardV1, plugin.HostFeaturePluginDashboardTreeV1)
			next.Dashboard = songTree(lastSavedColumn)
		},
	} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			mutate(h)
			review, err := h.service.Review(t.Context(), "local", testPlugin)
			if err != nil {
				t.Fatalf("a release adding a file tree was refused: %v", err)
			}
			if review.Plan.DashboardChange != DashboardAdded || review.Plan.FromFileTree {
				t.Fatalf("dashboard change = %q from tree %v", review.Plan.DashboardChange, review.Plan.FromFileTree)
			}
			if op, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token); err != nil || op.Status != StatusSucceeded {
				t.Fatalf("commit status %s: %v", op.Status, err)
			}
			link, pin := h.childPins(t)
			if *h.homeState(t).HomeProvider != h.to() || link != h.to() || pin != h.to() {
				t.Fatal("the Home or its project did not move with the tree release")
			}
		})
	}
}

// The tree feature alone, the tree feature for a page, or a tree beside a
// non-Home change are still beyond what the review accepts.
func TestAFileTreeUpgradeDoesNotLoosenTheRest(t *testing.T) {
	for name, mutate := range map[string]func(h *harness){
		"the feature without a tree": func(h *harness) {
			next := h.plugins.next.WorkspaceSurfaces
			next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeaturePluginDashboardTreeV1)
		},
		"the tree feature for a page": func(h *harness) {
			next := h.plugins.next.WorkspaceSurfaces
			next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeaturePluginDashboardV1, plugin.HostFeaturePluginDashboardTreeV1)
			next.Dashboard = &plugin.ContributedDashboard{Label: "Releases", EntryAsset: "dashboard/index.html"}
		},
		"a capability beside a tree": func(h *harness) {
			next := h.plugins.next.WorkspaceSurfaces
			next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeaturePluginDashboardTreeV1)
			next.Dashboard = songTree(lastSavedColumn)
			next.Capabilities = append(next.Capabilities, plugin.ContributedCapability{ID: "extra", Version: 1, Display: plugin.ContributionDisplay{Name: "Extra"}})
		},
	} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			mutate(h)
			if _, err := h.service.Review(t.Context(), "local", testPlugin); !errors.Is(err, ErrNotGuidanceOnly) {
				t.Fatalf("review error = %v, want ErrNotGuidanceOnly", err)
			}
		})
	}
}

func TestFileTreeChangeKinds(t *testing.T) {
	page := &plugin.ContributedDashboard{Label: "Releases", EntryAsset: "dashboard/index.html"}
	for name, tc := range map[string]struct {
		current, next *plugin.ContributedDashboard
		want          string
	}{
		"added":           {nil, songTree(lastSavedColumn), DashboardAdded},
		"same":            {songTree(lastSavedColumn), songTree(lastSavedColumn), ""},
		"column added":    {songTree(lastSavedColumn), songTree(lastSavedColumn, tempoColumn), DashboardChanged},
		"page to a tree":  {page, songTree(lastSavedColumn), DashboardChanged},
		"removed":         {songTree(lastSavedColumn), nil, DashboardRemoved},
		"heading renamed": {songTree(tempoColumn), songTree(plugin.DashboardTreeColumn{ID: "tempo_bpm", Label: "BPM"}), DashboardChanged},
	} {
		if got := dashboardChange(tc.current, tc.next); got != tc.want {
			t.Errorf("%s: dashboardChange = %q, want %q", name, got, tc.want)
		}
	}
}
