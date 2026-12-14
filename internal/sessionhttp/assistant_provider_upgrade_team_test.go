package sessionhttp

import (
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/homeupgrade"
)

// The update's review says the team in one short line (plain-song-team R32):
// the apps by the host table's names, its assistant, that songs keep their
// team, and that nothing is put on the map by the update.
func TestProviderUpgradeProjectTeamAddition(t *testing.T) {
	line := providerUpgradeProjectTeamAddition(homeupgrade.PlanProjectTeam{BlueprintID: "plain-song",
		RoleLabels: []string{"Song Assistant"}, Apps: []string{"Ableton Live", "Logic Pro"}, NounPlural: "Songs"})
	want := "Adds a team for songs made in Ableton Live and Logic Pro, with a Song Assistant you can add later. " +
		"Songs keep the team they have, and nothing is put on the map until you press it."
	if line != want {
		t.Fatalf("line = %q\nwant  %q", line, want)
	}
	// File types the table names no app for are not named as apps, and a Base
	// with no card of its own says projects.
	if line := providerUpgradeProjectTeamAddition(homeupgrade.PlanProjectTeam{}); !strings.HasPrefix(line, "Adds a team for projects made in other apps. Projects keep") {
		t.Fatalf("no apps = %q", line)
	}
	if line := providerUpgradeProjectTeamAddition(homeupgrade.PlanProjectTeam{Apps: []string{"A", "B", "C"}}); !strings.Contains(line, "A, B and C") {
		t.Fatalf("three apps = %q", line)
	}
}
