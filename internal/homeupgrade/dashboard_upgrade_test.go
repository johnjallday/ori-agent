package homeupgrade

import (
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/plugin"
)

// A Home-providing package updates through this review, so a release that adds
// a dashboard, or changes what its dashboard reads, must be acceptable here —
// otherwise such a plugin could never update its page (plugin dashboards
// PRD 39). The dashboard is plugin-level: Homes, their links and staffing move
// exactly as for a guidance-only release.
func TestADashboardChangeIsAnAcceptedHomeUpgrade(t *testing.T) {
	h := newHarness(t)
	next := h.plugins.next.WorkspaceSurfaces
	next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeaturePluginDashboardV1)
	next.Dashboard = &plugin.ContributedDashboard{Label: "Releases", EntryAsset: "dashboard/index.html", Reads: []string{"home.projects", "workspace.notes"}}

	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatalf("a release adding a dashboard was refused: %v", err)
	}
	if review.Plan.ToFingerprint != h.plugins.next.ComponentFingerprint {
		t.Fatalf("the plan does not pin the reviewed fingerprint: %q", review.Plan.ToFingerprint)
	}
	if review.Plan.DashboardChange != DashboardAdded {
		t.Fatalf("dashboard change = %q, want %q", review.Plan.DashboardChange, DashboardAdded)
	}
	if op, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token); err != nil || op.Status != StatusSucceeded {
		t.Fatalf("commit status %s: %v", op.Status, err)
	}
	home, err := h.store.Get(h.homeID)
	if err != nil {
		t.Fatal(err)
	}
	link, pin := h.childPins(t)
	if *home.GetAssistantProgramState().HomeProvider != h.to() || link != h.to() || pin != h.to() {
		t.Fatal("the Home or its project did not move with the dashboard release")
	}
}

func TestDashboardChangeKinds(t *testing.T) {
	tab := func(reads ...string) *plugin.ContributedDashboard {
		return &plugin.ContributedDashboard{Label: "Releases", EntryAsset: "dashboard/index.html", Reads: reads}
	}
	for name, tc := range map[string]struct {
		current, next *plugin.ContributedDashboard
		want          string
	}{
		"none":    {nil, nil, ""},
		"added":   {nil, tab(), DashboardAdded},
		"removed": {tab(), nil, DashboardRemoved},
		"same":    {tab("home.projects"), tab("home.projects"), ""},
		"changed": {tab("home.projects"), tab("home.projects", "workspace.notes"), DashboardChanged},
	} {
		if got := dashboardChange(tc.current, tc.next); got != tc.want {
			t.Errorf("%s: dashboardChange = %q, want %q", name, got, tc.want)
		}
	}
}

// A release that adds an outside host to its dashboard, and starts requiring
// the hosts feature for it, is a dashboard change the owner reviews; the
// hosts feature alone, with no host declared, is not.
func TestAddingADashboardHostIsAnAcceptedHomeUpgrade(t *testing.T) {
	h := newHarness(t)
	next := h.plugins.next.WorkspaceSurfaces
	next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeaturePluginDashboardV1, plugin.HostFeaturePluginDashboardHostsV1)
	next.Dashboard = &plugin.ContributedDashboard{
		Label: "Releases", EntryAsset: "dashboard/index.html", Reads: []string{"home.projects"},
		Hosts: []plugin.DashboardHost{{Host: "date.nager.at", Reason: "upcoming public holidays"}},
	}
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatalf("a release adding a dashboard host was refused: %v", err)
	}
	if review.Plan.DashboardChange != DashboardAdded {
		t.Fatalf("dashboard change = %q", review.Plan.DashboardChange)
	}

	h = newHarness(t)
	next = h.plugins.next.WorkspaceSurfaces
	next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeaturePluginDashboardV1, plugin.HostFeaturePluginDashboardHostsV1)
	next.Dashboard = &plugin.ContributedDashboard{Label: "Releases", EntryAsset: "dashboard/index.html"}
	if _, err := h.service.Review(t.Context(), "local", testPlugin); !errors.Is(err, ErrNotGuidanceOnly) {
		t.Fatalf("the hosts feature without a host was accepted: %v", err)
	}

	host := func(names ...string) *plugin.ContributedDashboard {
		dashboard := &plugin.ContributedDashboard{Label: "Releases", EntryAsset: "dashboard/index.html"}
		for _, name := range names {
			dashboard.Hosts = append(dashboard.Hosts, plugin.DashboardHost{Host: name, Reason: "numbers"})
		}
		return dashboard
	}
	if got := dashboardChange(host("api.example.com"), host("api.example.com", "date.nager.at")); got != DashboardChanged {
		t.Fatalf("adding a host = %q, want %q", got, DashboardChanged)
	}
}

// A release whose dashboard adds a key, and starts requiring the keys feature
// for it, is a dashboard change the owner reviews; the keys feature alone is
// not, and moving a key to another host is a change too.
func TestAddingADashboardKeyIsAnAcceptedHomeUpgrade(t *testing.T) {
	withKey := func(keyHost string) *plugin.ContributedDashboard {
		return &plugin.ContributedDashboard{
			Label: "Releases", EntryAsset: "dashboard/index.html",
			Hosts: []plugin.DashboardHost{{Host: "api.example.com", Reason: "numbers"}, {Host: "date.nager.at", Reason: "holidays"}},
			Keys:  []plugin.DashboardKeySpec{{ID: "example", Label: "Example API key", Host: keyHost, Header: "Authorization"}},
		}
	}
	features := []string{plugin.HostFeaturePluginDashboardV1, plugin.HostFeaturePluginDashboardHostsV1, plugin.HostFeaturePluginDashboardKeysV1}
	h := newHarness(t)
	next := h.plugins.next.WorkspaceSurfaces
	next.RequiresHostFeatures = append(next.RequiresHostFeatures, features...)
	next.Dashboard = withKey("api.example.com")
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatalf("a release adding a dashboard key was refused: %v", err)
	}
	if review.Plan.DashboardChange != DashboardAdded {
		t.Fatalf("dashboard change = %q", review.Plan.DashboardChange)
	}

	h = newHarness(t)
	next = h.plugins.next.WorkspaceSurfaces
	next.RequiresHostFeatures = append(next.RequiresHostFeatures, features...)
	next.Dashboard = withKey("api.example.com")
	next.Dashboard.Keys = nil
	if _, err := h.service.Review(t.Context(), "local", testPlugin); !errors.Is(err, ErrNotGuidanceOnly) {
		t.Fatalf("the keys feature without a key was accepted: %v", err)
	}

	if got := dashboardChange(withKey("api.example.com"), withKey("date.nager.at")); got != DashboardChanged {
		t.Fatalf("moving a key = %q, want %q", got, DashboardChanged)
	}
}

func TestDashboardUpgradeDoesNotLoosenTheRest(t *testing.T) {
	// The feature alone, with no dashboard, is still a change beyond guidance.
	h := newHarness(t)
	h.plugins.next.WorkspaceSurfaces.RequiresHostFeatures = append(h.plugins.next.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeaturePluginDashboardV1)
	if _, err := h.service.Review(t.Context(), "local", testPlugin); !errors.Is(err, ErrNotGuidanceOnly) {
		t.Fatalf("the dashboard feature without a dashboard was accepted: %v", err)
	}

	// A dashboard beside another non-Home change is still refused.
	h = newHarness(t)
	next := h.plugins.next.WorkspaceSurfaces
	next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeaturePluginDashboardV1)
	next.Dashboard = &plugin.ContributedDashboard{Label: "Releases", EntryAsset: "dashboard/index.html"}
	next.Capabilities = append(next.Capabilities, plugin.ContributedCapability{ID: "extra", Version: 1, Display: plugin.ContributionDisplay{Name: "Extra"}})
	if _, err := h.service.Review(t.Context(), "local", testPlugin); !errors.Is(err, ErrNotGuidanceOnly) {
		t.Fatalf("a capability slipped in beside a dashboard: %v", err)
	}
}

// plugin_dashboard_home_labels_v1 may start being required only by a release
// whose page reads the Home's tags and groups. The page's own change then says
// what it reads now; the feature without the read is still beyond guidance.
func TestTheHomeLabelsFeatureIsAcceptedOnlyWithTheRead(t *testing.T) {
	review := func(reads ...string) (Review, error) {
		h := newHarness(t)
		next := h.plugins.next.WorkspaceSurfaces
		next.RequiresHostFeatures = append(next.RequiresHostFeatures,
			plugin.HostFeaturePluginDashboardV1, plugin.HostFeaturePluginDashboardHomeLabelsV1)
		next.Dashboard = &plugin.ContributedDashboard{Label: "Songs", EntryAsset: "dashboard/index.html", Reads: reads}
		return h.service.Review(t.Context(), "local", testPlugin)
	}
	reviewed, err := review("home.projects", "home.labels")
	if err != nil {
		t.Fatalf("a page that reads the Home's tags was refused: %v", err)
	}
	if reviewed.Plan.DashboardPageChange != DashboardAdded {
		t.Fatalf("page change = %q", reviewed.Plan.DashboardPageChange)
	}
	if _, err := review("home.projects"); !errors.Is(err, ErrNotGuidanceOnly) {
		t.Fatalf("the feature without the read was accepted: %v", err)
	}
}

// plugin_dashboard_screens_v1 may start being required only by a release whose
// page may ask Ori to show a screen of Ori's own. The feature without a screen
// is still beyond guidance, and adding a screen to a page is a change to it.
func TestTheScreensFeatureIsAcceptedOnlyWithAScreen(t *testing.T) {
	page := func(screens ...string) *plugin.ContributedDashboard {
		return &plugin.ContributedDashboard{Label: "Songs", EntryAsset: "dashboard/index.html",
			Reads: []string{"home.projects"}, Screens: screens}
	}
	review := func(screens ...string) (Review, error) {
		h := newHarness(t)
		next := h.plugins.next.WorkspaceSurfaces
		next.RequiresHostFeatures = append(next.RequiresHostFeatures,
			plugin.HostFeaturePluginDashboardV1, plugin.HostFeaturePluginDashboardScreensV1)
		next.Dashboard = page(screens...)
		return h.service.Review(t.Context(), "local", testPlugin)
	}
	reviewed, err := review("home.project")
	if err != nil {
		t.Fatalf("a page that may ask for a screen was refused: %v", err)
	}
	if reviewed.Plan.DashboardPageChange != DashboardAdded {
		t.Fatalf("page change = %q", reviewed.Plan.DashboardPageChange)
	}
	if _, err := review(); !errors.Is(err, ErrNotGuidanceOnly) {
		t.Fatalf("the feature without a screen was accepted: %v", err)
	}
	if got := dashboardChange(page(), page("home.project")); got != DashboardChanged {
		t.Fatalf("adding a screen = %q, want %q", got, DashboardChanged)
	}
}

// plugin_dashboard_list_screen_v1 may start being required only by a release
// whose page may ask for Ori's own list of the Home's projects (the page's tab
// then takes the place of Ori's button, which the review says). The feature
// with one project's screen alone is still beyond guidance, and a page that
// starts asking for the list has changed.
func TestTheListScreenFeatureIsAcceptedOnlyWithTheListScreen(t *testing.T) {
	page := func(screens ...string) *plugin.ContributedDashboard {
		return &plugin.ContributedDashboard{Label: "Songs", EntryAsset: "dashboard/index.html",
			Reads: []string{"home.projects"}, Screens: screens}
	}
	review := func(screens ...string) (Review, error) {
		h := newHarness(t)
		next := h.plugins.next.WorkspaceSurfaces
		next.RequiresHostFeatures = append(next.RequiresHostFeatures,
			plugin.HostFeaturePluginDashboardV1, plugin.HostFeaturePluginDashboardScreensV1,
			plugin.HostFeaturePluginDashboardListScreenV1)
		next.Dashboard = page(screens...)
		return h.service.Review(t.Context(), "local", testPlugin)
	}
	reviewed, err := review("home.project", "home.project_list")
	if err != nil {
		t.Fatalf("a page that may ask for the list was refused: %v", err)
	}
	if reviewed.Plan.DashboardPageChange != DashboardAdded {
		t.Fatalf("page change = %q", reviewed.Plan.DashboardPageChange)
	}
	if _, err := review("home.project"); !errors.Is(err, ErrNotGuidanceOnly) {
		t.Fatalf("the list feature without the list screen was accepted: %v", err)
	}
	if got := dashboardChange(page("home.project"), page("home.project", "home.project_list")); got != DashboardChanged {
		t.Fatalf("adding the list screen = %q, want %q", got, DashboardChanged)
	}
}

// plugin_dashboard_home_fill_v1 may start being required only by a release
// whose page reads how the filling stands. The feature without the read is
// still beyond guidance, and a page that starts reading it has changed.
func TestTheHomeFillFeatureIsAcceptedOnlyWithTheRead(t *testing.T) {
	page := func(reads ...string) *plugin.ContributedDashboard {
		return &plugin.ContributedDashboard{Label: "Songs", EntryAsset: "dashboard/index.html", Reads: reads}
	}
	review := func(reads ...string) (Review, error) {
		h := newHarness(t)
		next := h.plugins.next.WorkspaceSurfaces
		next.RequiresHostFeatures = append(next.RequiresHostFeatures,
			plugin.HostFeaturePluginDashboardV1, plugin.HostFeaturePluginDashboardHomeFillV1)
		next.Dashboard = page(reads...)
		return h.service.Review(t.Context(), "local", testPlugin)
	}
	reviewed, err := review("home.projects", "home.sheet", "home.fill")
	if err != nil {
		t.Fatalf("a page that reads how the filling stands was refused: %v", err)
	}
	if reviewed.Plan.DashboardPageChange != DashboardAdded {
		t.Fatalf("page change = %q", reviewed.Plan.DashboardPageChange)
	}
	if _, err := review("home.projects", "home.sheet"); !errors.Is(err, ErrNotGuidanceOnly) {
		t.Fatalf("the feature without the read was accepted: %v", err)
	}
	if got := dashboardChange(page("home.projects", "home.sheet"), page("home.projects", "home.sheet", "home.fill")); got != DashboardChanged {
		t.Fatalf("adding the read = %q, want %q", got, DashboardChanged)
	}
	// Ori's question alone is a use of the feature too, beside the screens one.
	h := newHarness(t)
	next := h.plugins.next.WorkspaceSurfaces
	next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeaturePluginDashboardV1,
		plugin.HostFeaturePluginDashboardScreensV1, plugin.HostFeaturePluginDashboardHomeFillV1)
	next.Dashboard = &plugin.ContributedDashboard{Label: "Songs", EntryAsset: "dashboard/index.html",
		Reads: []string{"home.projects"}, Screens: []string{"home.fill"}}
	if _, err := h.service.Review(t.Context(), "local", testPlugin); err != nil {
		t.Fatalf("a page that may ask for Ori's question was refused: %v", err)
	}
}
