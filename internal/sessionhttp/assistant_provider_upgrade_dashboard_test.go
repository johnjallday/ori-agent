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
		if got := providerUpgradeDashboardAddition(change, tab); got != want {
			t.Errorf("%q: %q, want %q", change, got, want)
		}
	}
	if got := providerUpgradeDashboardAddition(homeupgrade.DashboardChanged, nil); got != "Changes its full-page tab. Everything it reads is listed below." {
		t.Errorf("unlabelled change = %q", got)
	}
	// A tab with outside hosts says the hosts are listed too.
	withHosts := &plugin.DashboardDisclosure{Label: "Releases", Hosts: []plugin.HostDisclosure{{Host: "date.nager.at", Reason: "holidays"}}}
	if got := providerUpgradeDashboardAddition(homeupgrade.DashboardChanged, withHosts); got != "Changes its full-page tab, “Releases”. Everything it reads and every outside service it contacts is listed below." {
		t.Errorf("change with hosts = %q", got)
	}
}
