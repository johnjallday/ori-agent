package reviewedintegration

import (
	"slices"
	"strings"
	"testing"
)

// Floors a Home provider moved past (tags-by-kind 2.1): compiled, bounded,
// older than the floor and newest first, each with a verified commit and a
// feature list the newer floor's contains.

func earlierFloorProvider() HomeProvider {
	provider, ok := HomeProviderFor("music-project-management")
	if !ok {
		panic("music provider missing")
	}
	// The built-in floor is 0.14.0. The stand-in earlier floors here drop the
	// tag kinds (0.12.0) and then the display words too (0.11.0), with stand-in
	// commits; each list stays inside the floor's own.
	without := func(drop ...string) []string {
		return slices.DeleteFunc(slices.Clone(provider.RequiredHostFeatures),
			func(feature string) bool { return slices.Contains(drop, feature) })
	}
	provider.EarlierFloors = []HomeProviderFloor{
		{Version: "0.12.0", FallbackCommit: strings.Repeat("e", 40),
			RequiredHostFeatures: without("project_card_tag_kinds_v1")},
		{Version: "0.11.0", FallbackCommit: strings.Repeat("d", 40),
			RequiredHostFeatures: without("project_card_tag_kinds_v1", "home_display_words_v1")},
	}
	return provider
}

func TestHomeProviderNormalizationAcceptsEarlierFloors(t *testing.T) {
	provider, err := normalizeHomeProvider(earlierFloorProvider())
	if err != nil {
		t.Fatalf("normalize: %v", err)
	}
	earlier := provider.AtEarlierFloor(provider.EarlierFloors[0])
	if earlier.MinimumVersion != "0.12.0" || earlier.FallbackCommit != strings.Repeat("e", 40) ||
		slices.Contains(earlier.RequiredHostFeatures, "project_card_tag_kinds_v1") || earlier.EarlierFloors != nil ||
		earlier.ReleaseEntry().FallbackSource() == provider.ReleaseEntry().FallbackSource() {
		t.Fatalf("at the earlier floor = %+v", earlier)
	}
	// AtEarlierFloor and Clone never share the provider's slices.
	clone := provider.Clone()
	clone.EarlierFloors[0].RequiredHostFeatures[0] = "changed"
	if provider.EarlierFloors[0].RequiredHostFeatures[0] == "changed" {
		t.Fatal("Clone shares an earlier floor's features")
	}
}

func TestHomeProviderNormalizationRejectsInvalidEarlierFloors(t *testing.T) {
	for name, mutate := range map[string]func(*HomeProvider){
		"five floors": func(p *HomeProvider) {
			for len(p.EarlierFloors) <= MaxHomeProviderEarlierFloors {
				last := p.EarlierFloors[len(p.EarlierFloors)-1]
				last.Version = "0.0." + string(rune('1'+len(p.EarlierFloors)))
				p.EarlierFloors = append(p.EarlierFloors, last)
			}
		},
		"at the floor":    func(p *HomeProvider) { p.EarlierFloors[0].Version = p.MinimumVersion },
		"above the floor": func(p *HomeProvider) { p.EarlierFloors[0].Version = "99.0.0" },
		"oldest first":    func(p *HomeProvider) { p.EarlierFloors[0], p.EarlierFloors[1] = p.EarlierFloors[1], p.EarlierFloors[0] },
		"not a version":   func(p *HomeProvider) { p.EarlierFloors[1].Version = "latest" },
		"no commit":       func(p *HomeProvider) { p.EarlierFloors[0].FallbackCommit = "" },
		"a short commit":  func(p *HomeProvider) { p.EarlierFloors[0].FallbackCommit = "e1" },
		"no features":     func(p *HomeProvider) { p.EarlierFloors[0].RequiredHostFeatures = nil },
		"a feature twice": func(p *HomeProvider) {
			p.EarlierFloors[1].RequiredHostFeatures = append(p.EarlierFloors[1].RequiredHostFeatures, p.EarlierFloors[1].RequiredHostFeatures[0])
		},
		"a feature the newer lacks": func(p *HomeProvider) {
			p.EarlierFloors[1].RequiredHostFeatures = append(p.EarlierFloors[1].RequiredHostFeatures, "project_card_tag_kinds_v1")
			p.EarlierFloors[0].RequiredHostFeatures = slices.DeleteFunc(p.EarlierFloors[0].RequiredHostFeatures,
				func(feature string) bool { return feature == "project_card_tag_kinds_v1" })
		},
		"an invalid feature": func(p *HomeProvider) { p.EarlierFloors[0].RequiredHostFeatures[0] = "Not A Feature" },
	} {
		t.Run(name, func(t *testing.T) {
			provider := earlierFloorProvider()
			mutate(&provider)
			if _, err := normalizeHomeProvider(provider); err == nil {
				t.Fatal("an invalid earlier floor was accepted")
			}
		})
	}
}
