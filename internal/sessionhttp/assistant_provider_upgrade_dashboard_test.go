package sessionhttp

import (
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/homeupgrade"
	"github.com/johnjallday/ori-agent/internal/plugin"
)

const (
	added   = homeupgrade.DashboardAdded
	changed = homeupgrade.DashboardChanged
	removed = homeupgrade.DashboardRemoved

	treeSummary = " The Home opens on that tab. Ori draws it: the plugin runs no code in it and nothing is sent to the plugin."
)

// A release that changes the plugin's full-page tab says so in the review's
// "What this release adds" list, so the dialog never describes it as a
// guidance-only or skill-text change.
func TestProviderUpgradeDashboardAdditionsNameTheTab(t *testing.T) {
	tab := &plugin.DashboardDisclosure{Label: "Releases"}
	for change, want := range map[string][]string{
		added:   {"Adds a full-page tab, “Releases”, to this Home. Everything it reads is listed below."},
		changed: {"Changes its full-page tab, “Releases”. Everything it reads is listed below."},
		removed: {"Removes its full-page tab."},
		"":      nil,
	} {
		if got := providerUpgradeDashboardAdditions(change, "", tab); !slices.Equal(got, want) {
			t.Errorf("%q: %q, want %q", change, got, want)
		}
	}
	for change, want := range map[string]string{
		added:   "Adds a full-page tab to this Home. Everything it reads is listed below.",
		changed: "Changes its full-page tab. Everything it reads is listed below.",
	} {
		if got := providerUpgradeDashboardAdditions(change, "", nil); !slices.Equal(got, []string{want}) {
			t.Errorf("unlabelled %q = %q", change, got)
		}
	}
	// A tab with outside hosts says the hosts are listed too.
	withHosts := &plugin.DashboardDisclosure{Label: "Releases", Hosts: []plugin.HostDisclosure{{Host: "date.nager.at", Reason: "holidays"}}}
	if got := providerUpgradeDashboardAdditions(changed, "", withHosts); !slices.Equal(got, []string{"Changes its full-page tab, “Releases”. Everything it reads and every outside service it contacts is listed below."}) {
		t.Errorf("change with hosts = %q", got)
	}
	// A page that may ask Ori to show a screen of Ori's own says that list is
	// below too, alone and beside outside services.
	screens := []plugin.ScreenDisclosure{{ID: "home.project", Label: "A project", Detail: "on a Home"}}
	withScreens := &plugin.DashboardDisclosure{Label: "Songs", Screens: screens}
	if got := providerUpgradeDashboardAdditions(added, "", withScreens); !slices.Equal(got, []string{"Adds a full-page tab, “Songs”, to this Home. Everything it reads and every screen of Ori's it may ask for is listed below."}) {
		t.Errorf("add with screens = %q", got)
	}
	withBoth := &plugin.DashboardDisclosure{Label: "Songs", Screens: screens, Hosts: withHosts.Hosts}
	if got := providerUpgradeDashboardAdditions(changed, "", withBoth); !slices.Equal(got, []string{"Changes its full-page tab, “Songs”. Everything it reads, every outside service it contacts and every screen of Ori's it may ask for is listed below."}) {
		t.Errorf("change with hosts and screens = %q", got)
	}
}

// A declared file tree is worded as columns on the Files tab, with their
// headings, that the Home opens on it and that Ori draws it (home-song-tree R6,
// R7), never as a full-page tab.
func TestProviderUpgradeDashboardAdditionsWordAFileTree(t *testing.T) {
	tree := &plugin.DashboardDisclosure{FileTree: &plugin.FileTreeDisclosure{Columns: []string{"Last saved", "Tempo"}}}
	for _, tc := range []struct {
		page, tree string
		dashboard  *plugin.DashboardDisclosure
		want       []string
	}{
		{"", added, tree, []string{"Adds columns to the Files tab on this Home: Last saved, Tempo." + treeSummary}},
		{"", changed, tree, []string{"Changes the columns it adds to the Files tab on this Home: Last saved, Tempo." + treeSummary}},
		{removed, added, tree, []string{"Replaces its full-page tab with columns on the Files tab on this Home: Last saved, Tempo." + treeSummary}},
		{"", removed, nil, []string{"Removes its columns from the Files tab. The tab stays."}},
		{added, removed, &plugin.DashboardDisclosure{Label: "Releases"},
			[]string{"Replaces its columns on the Files tab with a full-page tab, “Releases”, on this Home. Everything it reads is listed below."}},
		{"", "", tree, nil},
	} {
		if got := providerUpgradeDashboardAdditions(tc.page, tc.tree, tc.dashboard); !slices.Equal(got, tc.want) {
			t.Errorf("page %q tree %q: %q, want %q", tc.page, tc.tree, got, tc.want)
		}
	}
}

// A dashboard may declare both, and the review words each part by what the
// release does to it. A part the release leaves alone is not mentioned, so a
// tab added beside columns the Home already had is not called a replacement.
func TestProviderUpgradeDashboardAdditionsWordEachPartOfAPair(t *testing.T) {
	pair := &plugin.DashboardDisclosure{
		Label:    "Songs",
		FileTree: &plugin.FileTreeDisclosure{Columns: []string{"Last saved", "Tempo"}},
	}
	tabAdded := "Adds a full-page tab, “Songs”, to this Home. Everything it reads is listed below."
	tabChanged := "Changes its full-page tab, “Songs”. Everything it reads is listed below."
	columnsAdded := "Adds columns to the Files tab on this Home: Last saved, Tempo." + treeSummary
	columnsChanged := "Changes the columns it adds to the Files tab on this Home: Last saved, Tempo." + treeSummary
	for name, tc := range map[string]struct {
		page, tree string
		dashboard  *plugin.DashboardDisclosure
		want       []string
	}{
		"a tab beside columns it had":       {added, "", pair, []string{tabAdded}},
		"columns beside a tab it had":       {"", added, pair, []string{columnsAdded}},
		"both at once":                      {added, added, pair, []string{columnsAdded, tabAdded}},
		"a tab added and the columns moved": {added, changed, pair, []string{columnsChanged, tabAdded}},
		"both changed":                      {changed, changed, pair, []string{columnsChanged, tabChanged}},
		"only the tab changed":              {changed, "", pair, []string{tabChanged}},
		"the tab dropped, columns kept": {removed, "", &plugin.DashboardDisclosure{FileTree: pair.FileTree},
			[]string{"Removes its full-page tab."}},
		"the columns dropped, tab kept": {"", removed, &plugin.DashboardDisclosure{Label: "Songs"},
			[]string{"Removes its columns from the Files tab. The tab stays."}},
		"both dropped": {removed, removed, nil,
			[]string{"Removes its columns from the Files tab. The tab stays.", "Removes its full-page tab."}},
	} {
		if got := providerUpgradeDashboardAdditions(tc.page, tc.tree, tc.dashboard); !slices.Equal(got, tc.want) {
			t.Errorf("%s: %q, want %q", name, got, tc.want)
		}
	}
}
