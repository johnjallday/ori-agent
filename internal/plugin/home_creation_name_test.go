package plugin

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestHomeCreationNameIsAGatedProposalNotAStationRename(t *testing.T) {
	fixture := func(t *testing.T, name string, feature bool) []byte {
		t.Helper()
		var root map[string]any
		if err := json.Unmarshal(independentHomeContributionJSON(t), &root); err != nil {
			t.Fatal(err)
		}
		if name != "" {
			root["assistant_program_homes"].([]any)[0].(map[string]any)["default_home_name"] = name
		}
		if feature {
			root["requires_host_features"] = append(root["requires_host_features"].([]any), HostFeatureHomeCreationNameV1)
		}
		b, err := json.Marshal(root)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	old, err := ParseSurfaceContribution(fixture(t, "", false))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ParseSurfaceContribution(fixture(t, "New studio", false)); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("missing gate: %v", err)
	}
	next, err := ParseSurfaceContribution(fixture(t, "New studio", true))
	if err != nil {
		t.Fatal(err)
	}
	older := slices.DeleteFunc(HostFeatures(), func(f string) bool { return f == HostFeatureHomeCreationNameV1 })
	if err := next.ValidateForHost(1, older); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("older host: %v", err)
	}
	before, after := old.AssistantProgramHomes[0], next.AssistantProgramHomes[0]
	owner := workspace.AssistantProgramHomeOwner{PluginID: old.Name, ProgramID: before.ID}
	proposal := func(h projecttemplates.AssistantProgramHome) string {
		return projecttemplates.AssistantProgramHomeTemplate(h, owner).GroupRequirement.DefaultHomeName
	}
	if after.StationName != before.StationName || after.AssistantProgram().StationName != before.StationName ||
		proposal(before) != before.StationName || proposal(after) != "New studio" ||
		projecttemplates.AssistantProgramHomeDigest(before) == projecttemplates.AssistantProgramHomeDigest(after) {
		t.Fatal("default not confined to new group proposal and provider evidence")
	}
	for _, name := range []string{"   ", "/outside", "a\\b", "a\nb", "..", "a\u202eb", strings.Repeat("é", 61)} {
		if _, err := ParseSurfaceContribution(fixture(t, name, true)); err == nil {
			t.Errorf("accepted invalid creation name %q", name)
		}
	}
}
