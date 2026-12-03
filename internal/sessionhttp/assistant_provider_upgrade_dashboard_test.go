package sessionhttp

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/homeupgrade"
	"github.com/johnjallday/ori-agent/internal/plugin"
)

// A release that changes the plugin's full-page tab says so in the review's
// "What this release adds" list, so the dialog never describes it as a
// guidance-only or skill-text change.
func TestProviderUpgradeDashboardAdditionNamesTheTab(t *testing.T) {
	tab := &plugin.DashboardDisclosure{Label: "Releases"}
	for change, want := range map[string]string{
		homeupgrade.DashboardAdded:   "Adds a full-page tab, “Releases”, to this Home. Everything it reads is listed below.",
		homeupgrade.DashboardChanged: "Changes its full-page tab, “Releases”. Everything it reads is listed below.",
		homeupgrade.DashboardRemoved: "Removes its full-page tab.",
		"":                           "",
	} {
		if got := providerUpgradeDashboardAddition(change, false, tab); got != want {
			t.Errorf("%q: %q, want %q", change, got, want)
		}
	}
	if got := providerUpgradeDashboardAddition(homeupgrade.DashboardChanged, false, nil); got != "Changes its full-page tab. Everything it reads is listed below." {
		t.Errorf("unlabelled change = %q", got)
	}
	// A tab with outside hosts says the hosts are listed too.
	withHosts := &plugin.DashboardDisclosure{Label: "Releases", Hosts: []plugin.HostDisclosure{{Host: "date.nager.at", Reason: "holidays"}}}
	if got := providerUpgradeDashboardAddition(homeupgrade.DashboardChanged, false, withHosts); got != "Changes its full-page tab, “Releases”. Everything it reads and every outside service it contacts is listed below." {
		t.Errorf("change with hosts = %q", got)
	}
}

// A declared file tree is worded as columns on the Files tab, with their
// headings, that the Home opens on it and that Ori draws it (home-song-tree R6,
// R7), never as a full-page tab.
func TestProviderUpgradeDashboardAdditionWordsAFileTree(t *testing.T) {
	tree := &plugin.DashboardDisclosure{FileTree: &plugin.FileTreeDisclosure{Columns: []string{"Last saved", "Tempo"}}}
	summary := " The Home opens on that tab. Ori draws it: the plugin runs no code in it and nothing is sent to the plugin."
	for _, tc := range []struct {
		change    string
		fromTree  bool
		dashboard *plugin.DashboardDisclosure
		want      string
	}{
		{homeupgrade.DashboardAdded, false, tree, "Adds columns to the Files tab on this Home: Last saved, Tempo." + summary},
		{homeupgrade.DashboardChanged, true, tree, "Changes the columns it adds to the Files tab on this Home: Last saved, Tempo." + summary},
		{homeupgrade.DashboardChanged, false, tree, "Replaces its full-page tab with columns on the Files tab on this Home: Last saved, Tempo." + summary},
		{homeupgrade.DashboardRemoved, true, nil, "Removes its columns from the Files tab. The tab stays."},
		{homeupgrade.DashboardChanged, true, &plugin.DashboardDisclosure{Label: "Releases"},
			"Replaces its columns on the Files tab with a full-page tab, “Releases”, on this Home. Everything it reads is listed below."},
		{"", true, tree, ""},
	} {
		if got := providerUpgradeDashboardAddition(tc.change, tc.fromTree, tc.dashboard); got != tc.want {
			t.Errorf("%q from tree %v: %q, want %q", tc.change, tc.fromTree, got, tc.want)
		}
	}
}
