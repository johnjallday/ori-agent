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
			if review.Plan.DashboardChange != DashboardAdded || review.Plan.DashboardTreeChange != DashboardAdded || review.Plan.DashboardPageChange != "" {
				t.Fatalf("dashboard change = %q, tree %q, page %q", review.Plan.DashboardChange, review.Plan.DashboardTreeChange, review.Plan.DashboardPageChange)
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

// songsPage is a page beside the given tree: the Home's songs, read only.
func songsPage(tree *plugin.ContributedDashboard) *plugin.ContributedDashboard {
	page := &plugin.ContributedDashboard{Label: "Songs", EntryAsset: "dashboard/index.html", Reads: []string{"home.projects", "home.sheet"}}
	if tree != nil {
		page.FileTree = tree.FileTree.Clone()
	}
	return page
}

// A Home on a release with a declared tree moves to one that keeps the tree
// and adds a page beside it, in one review. The release starts requiring the
// page's feature and the pair's; the plan says the page is added and the tree
// is left alone, so the review does not call the columns replaced.
func TestAReleaseAddingAPageBesideItsFileTreeIsAccepted(t *testing.T) {
	for name, tree := range map[string]*plugin.ContributedDashboard{
		"the same columns":  songTree(lastSavedColumn),
		"one more column":   songTree(lastSavedColumn, tempoColumn),
		"another sort only": {FileTree: &plugin.DashboardFileTree{Columns: []plugin.DashboardTreeColumn{lastSavedColumn}}},
	} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			installed := h.plugins.installed
			installed.WorkspaceSurfaces.RequiresHostFeatures = append(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeaturePluginDashboardTreeV1)
			installed.WorkspaceSurfaces.Dashboard = songTree(lastSavedColumn)
			h.plugins.set(installed)
			next := h.plugins.next.WorkspaceSurfaces
			next.AssistantProgramHomes[0].ProjectSheet = keptSheet()
			next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureHomeSheetV1,
				plugin.HostFeaturePluginDashboardTreeV1, plugin.HostFeaturePluginDashboardV1, plugin.HostFeaturePluginDashboardPageAndTreeV1)
			next.Dashboard = songsPage(tree)

			review, err := h.service.Review(t.Context(), "local", testPlugin)
			if err != nil {
				t.Fatalf("a release adding a page beside its tree was refused: %v", err)
			}
			wantTree := ""
			if name != "the same columns" {
				wantTree = DashboardChanged
			}
			if review.Plan.DashboardChange != DashboardChanged || review.Plan.DashboardPageChange != DashboardAdded || review.Plan.DashboardTreeChange != wantTree {
				t.Fatalf("dashboard change = %q, page %q, tree %q", review.Plan.DashboardChange, review.Plan.DashboardPageChange, review.Plan.DashboardTreeChange)
			}
			if op, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token); err != nil || op.Status != StatusSucceeded {
				t.Fatalf("commit status %s: %v", op.Status, err)
			}
			link, pin := h.childPins(t)
			if *h.homeState(t).HomeProvider != h.to() || link != h.to() || pin != h.to() {
				t.Fatal("the Home or its project did not move with the release")
			}
		})
	}
}

// The pair's feature is set aside only for a release that declares the pair.
// Each release here requires just the features its own dashboard uses, which
// the review accepts, so the refusal is the pair's feature and nothing else.
func TestThePairFeatureWithoutThePairIsNotAccepted(t *testing.T) {
	for name, tc := range map[string]struct {
		dashboard *plugin.ContributedDashboard
		own       []string
	}{
		"a tree alone": {songTree(lastSavedColumn), []string{plugin.HostFeaturePluginDashboardTreeV1}},
		"a page alone": {songsPage(nil), []string{plugin.HostFeaturePluginDashboardV1}},
		"no dashboard": {nil, nil},
	} {
		t.Run(name, func(t *testing.T) {
			review := func(features ...string) error {
				h := newHarness(t)
				next := h.plugins.next.WorkspaceSurfaces
				next.RequiresHostFeatures = append(next.RequiresHostFeatures, features...)
				next.Dashboard = tc.dashboard
				_, err := h.service.Review(t.Context(), "local", testPlugin)
				return err
			}
			if err := review(tc.own...); err != nil {
				t.Fatalf("with its own features only: %v", err)
			}
			withPair := append(append([]string{}, tc.own...), plugin.HostFeaturePluginDashboardPageAndTreeV1)
			if err := review(withPair...); !errors.Is(err, ErrNotGuidanceOnly) {
				t.Fatalf("with the pair's feature: review error = %v, want ErrNotGuidanceOnly", err)
			}
		})
	}
}

// Each part of a dashboard has its own change, so the review can leave out a
// part the release does not touch.
func TestDashboardPartChangeKinds(t *testing.T) {
	tree, wider := songTree(lastSavedColumn), songTree(lastSavedColumn, tempoColumn)
	page := &plugin.ContributedDashboard{Label: "Releases", EntryAsset: "dashboard/index.html"}
	reads := &plugin.ContributedDashboard{Label: "Releases", EntryAsset: "dashboard/index.html", Reads: []string{"home.projects"}}
	for name, tc := range map[string]struct {
		current, next          *plugin.ContributedDashboard
		whole, wantPage, wantT string
	}{
		"nothing to nothing":          {nil, nil, "", "", ""},
		"a tree added":                {nil, tree, DashboardAdded, "", DashboardAdded},
		"a page added":                {nil, page, DashboardAdded, DashboardAdded, ""},
		"both added":                  {nil, songsPage(tree), DashboardAdded, DashboardAdded, DashboardAdded},
		"a page beside the tree":      {tree, songsPage(tree), DashboardChanged, DashboardAdded, ""},
		"a page and a wider tree":     {tree, songsPage(wider), DashboardChanged, DashboardAdded, DashboardChanged},
		"a tree beside the page":      {songsPage(nil), songsPage(tree), DashboardChanged, "", DashboardAdded},
		"the page reads more":         {page, reads, DashboardChanged, DashboardChanged, ""},
		"the pair, page reads more":   {songsPage(tree), func() *plugin.ContributedDashboard { d := songsPage(tree); d.Reads = d.Reads[:1]; return d }(), DashboardChanged, DashboardChanged, ""},
		"the pair, tree wider":        {songsPage(tree), songsPage(wider), DashboardChanged, "", DashboardChanged},
		"the pair unchanged":          {songsPage(tree), songsPage(tree), "", "", ""},
		"the page dropped, tree kept": {songsPage(tree), tree, DashboardChanged, DashboardRemoved, ""},
		"the tree dropped, page kept": {songsPage(tree), songsPage(nil), DashboardChanged, "", DashboardRemoved},
		"a tree in the page's place":  {page, tree, DashboardChanged, DashboardRemoved, DashboardAdded},
		"a page in the tree's place":  {tree, page, DashboardChanged, DashboardAdded, DashboardRemoved},
		"both removed":                {songsPage(tree), nil, DashboardRemoved, DashboardRemoved, DashboardRemoved},
	} {
		if got := dashboardChange(tc.current, tc.next); got != tc.whole {
			t.Errorf("%s: dashboardChange = %q, want %q", name, got, tc.whole)
		}
		if gotPage, gotTree := dashboardPartChanges(tc.current, tc.next); gotPage != tc.wantPage || gotTree != tc.wantT {
			t.Errorf("%s: page %q tree %q, want page %q tree %q", name, gotPage, gotTree, tc.wantPage, tc.wantT)
		}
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
