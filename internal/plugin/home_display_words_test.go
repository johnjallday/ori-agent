package plugin

import (
	"slices"
	"testing"
)

func TestDisplayWordsRequirementLeavesEarlierReleaseCompatible(t *testing.T) {
	installed, err := ParseSurfaceContribution(independentHomeContributionJSON(t))
	if err != nil {
		t.Fatal(err)
	}
	next := *installed
	next.RequiresHostFeatures = append(slices.Clone(installed.RequiresHostFeatures), HostFeatureHomeDisplayWordsV1)
	if err := next.ValidateForHost(1, HostFeatures()); err != nil {
		t.Fatal(err)
	}
	older := slices.DeleteFunc(HostFeatures(), func(f string) bool { return f == HostFeatureHomeDisplayWordsV1 })
	if err := next.ValidateForHost(1, older); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("candidate on older feature set: %v", err)
	}
	if err := installed.ValidateForHost(1, older); err != nil {
		t.Fatalf("installed release on older feature set: %v", err)
	}
}
