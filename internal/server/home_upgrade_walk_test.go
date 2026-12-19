package server

// The reviewed Base upgrade's walk (tags-by-kind 2.1): newest first, the first
// release the upgrade accepts, with the floors a provider moved past offered
// only to a Base below the floor, each checked against its own features.

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/integrationrelease"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
)

// steppingReleases publishes 0.13.0 (the floor, which needs the kinds
// feature) and keeps 0.12.0 (the rename) as an earlier floor whose release
// does not require it. The installed Base is on 0.11.0.
func steppingReleases(t *testing.T) (*homeReleases, *reviewedIntegrationUpdates, plugin.InstalledPlugin, string) {
	t.Helper()
	releases := newHomeReleases(t, "0.13.0")
	provider := releases.provider.Clone()
	// The rename's list is the built-in one without the kinds, with the display
	// words; the floor's adds the kinds back. Neither names a feature twice.
	rename := slices.DeleteFunc(slices.Clone(provider.RequiredHostFeatures),
		func(feature string) bool { return feature == plugin.HostFeatureProjectCardTagKindsV1 })
	if !slices.Contains(rename, plugin.HostFeatureHomeDisplayWordsV1) {
		rename = append(rename, plugin.HostFeatureHomeDisplayWordsV1)
	}
	provider.MinimumVersion = "0.13.0"
	provider.FallbackCommit = releases.candidates[0].Commit
	provider.RequiredHostFeatures = append(slices.Clone(rename), plugin.HostFeatureProjectCardTagKindsV1)
	renameCommit := strings.Repeat("e", 40)
	provider.EarlierFloors = []reviewedintegration.HomeProviderFloor{{Version: "0.12.0", FallbackCommit: renameCommit, RequiredHostFeatures: rename}}
	releases.provider = provider
	renameSource := provider.ReleaseEntry().PinnedSource(renameCommit)
	releases.versions = map[string]string{renameSource: "0.12.0"}
	releases.features = map[string][]string{renameSource: rename}
	updates := releases.updates()
	updates.homeProviderFor = func(id string) (reviewedintegration.HomeProvider, bool) {
		return provider.Clone(), id == provider.PluginID
	}
	installed := plugin.InstalledPlugin{Name: provider.PluginID, Version: "0.11.0", Format: provider.SourceFormat,
		Source: provider.ReleaseEntry().PinnedSource(strings.Repeat("f", 40))}
	return releases, updates, installed, renameSource
}

// Use the actual Music registry and fallback sources. Only the release reads
// and the Base's acceptance decision are simulated. The Songs dashboard change
// and the Base rename cannot share a review, even after the floor moves again.
func TestHomeUpgradeKeepsMusicDashboardAndRenameReachable(t *testing.T) {
	releases := newHomeReleases(t, musicFloor)
	provider := releases.provider
	entry := provider.ReleaseEntry()
	releases.candidates[0] = integrationrelease.Floor(entry)
	releases.versions = map[string]string{entry.FallbackSource(): musicFloor}
	releases.features = make(map[string][]string)
	for _, floor := range provider.EarlierFloors {
		source := entry.PinnedSource(floor.FallbackCommit)
		releases.versions[source] = floor.Version
		releases.features[source] = floor.RequiredHostFeatures
	}
	updates := releases.updates()
	installed := plugin.InstalledPlugin{Name: provider.PluginID, Version: "0.10.0", Format: provider.SourceFormat,
		Source: entry.PinnedSource("bd3d4362bcf356397c1df6aea601c5366a930863")}
	for _, want := range []string{"0.11.0", "0.12.0", musicFloor} {
		var accepted string
		reviewed, taken, err := updates.homeUpgradeRelease(t.Context(), installed,
			func(source string, _ plugin.SourceFormat) (bool, error) {
				if releases.versions[source] != want {
					return false, nil
				}
				accepted = source
				return true, nil
			})
		if err != nil || !reviewed || !taken {
			t.Fatalf("%s cannot reach %s: reviewed=%v taken=%v err=%v", installed.Version, want, reviewed, taken, err)
		}
		installed.Version, installed.Source = want, accepted
	}
}

func TestHomeUpgradeStepsThroughAnEarlierFloor(t *testing.T) {
	releases, updates, installed, renameSource := steppingReleases(t)
	newest := releases.candidates[0].Source
	var offered []string
	reviewed, taken, err := updates.homeUpgradeRelease(context.Background(), installed,
		func(source string, format plugin.SourceFormat) (bool, error) {
			offered = append(offered, source)
			return source == renameSource, nil
		})
	if !reviewed || !taken || err != nil {
		t.Fatalf("walk = reviewed %v taken %v err %v", reviewed, taken, err)
	}
	// The newest first, refused by the upgrade, then the earlier floor, which
	// passes its own check although it lacks the floor's newest feature.
	if !slices.Equal(offered, []string{newest, renameSource}) || !slices.Equal(releases.inspected, offered) {
		t.Fatalf("offered %v, inspected %v", offered, releases.inspected)
	}
}

func TestEarlierFloorsReachOnlyTheHomeUpgrade(t *testing.T) {
	releases, updates, installed, renameSource := steppingReleases(t)
	newest := releases.candidates[0].Source
	if result, handled, err := updates.availability(installed); err != nil || !handled || result.AvailableVersion != "0.13.0" {
		t.Fatalf("availability = %#v, %v, %v", result, handled, err)
	}
	if replacement := updates.replacement(context.Background(), installed); replacement.Source != newest {
		t.Fatalf("replacement = %#v, want the newest release", replacement)
	}
	if slices.Contains(releases.inspected, renameSource) {
		t.Fatal("the Plugins page's reads inspected an earlier floor")
	}
	// A Base already on the floor never walks below it, and inspects nothing.
	releases.inspected = nil
	current := installed
	current.Version = "0.13.0"
	reviewed, taken, err := updates.homeUpgradeRelease(context.Background(), current,
		func(string, plugin.SourceFormat) (bool, error) { return true, nil })
	if !reviewed || taken || err != nil || len(releases.inspected) != 0 {
		t.Fatalf("a Base on the floor: reviewed %v taken %v err %v inspected %v", reviewed, taken, err, releases.inspected)
	}
	// A plugin the host does not review is left to its recorded source.
	local := installed
	local.Source = t.TempDir()
	if reviewed, _, _ := updates.homeUpgradeRelease(context.Background(), local,
		func(string, plugin.SourceFormat) (bool, error) { return true, nil }); reviewed {
		t.Fatal("a local copy was walked as reviewed")
	}
}

// An earlier floor's release is checked against that floor's own features: a
// release missing one of them is refused, and the walk stops with an error.
func TestAnEarlierFloorIsCheckedAgainstItsOwnFeatures(t *testing.T) {
	releases, updates, installed, renameSource := steppingReleases(t)
	releases.features[renameSource] = slices.DeleteFunc(slices.Clone(releases.features[renameSource]),
		func(feature string) bool { return feature == plugin.HostFeatureHomeDisplayWordsV1 })
	_, taken, err := updates.homeUpgradeRelease(context.Background(), installed,
		func(source string, _ plugin.SourceFormat) (bool, error) { return source == renameSource, nil })
	if taken || err == nil {
		t.Fatalf("a release short of its floor's features: taken %v err %v", taken, err)
	}
}

func TestWalkStepsOverAnUnloadableReleaseButNeverOverAFailure(t *testing.T) {
	releases, updates, installed, renameSource := steppingReleases(t)
	newest := releases.candidates[0].Source
	take := func(source string, _ plugin.SourceFormat) (bool, error) { return true, nil }
	// This build cannot load the newest: the walk goes on to the earlier floor.
	releases.newerHost[newest] = true
	if _, taken, err := updates.homeUpgradeRelease(context.Background(), installed, take); !taken || err != nil ||
		releases.inspected[len(releases.inspected)-1] != renameSource {
		t.Fatalf("an unloadable newest: taken %v err %v inspected %v", taken, err, releases.inspected)
	}
	// A release that is not the reviewed Home stops the walk; nothing older is
	// tried in its place.
	releases.newerHost = map[string]bool{}
	releases.impostor[newest] = true
	releases.inspected = nil
	if _, taken, err := updates.homeUpgradeRelease(context.Background(), installed, take); taken || err == nil ||
		slices.Contains(releases.inspected, renameSource) {
		t.Fatalf("an impostor: taken %v err %v inspected %v", taken, err, releases.inspected)
	}
	// take's own error stops the walk too.
	releases.impostor = map[string]bool{}
	boom := errors.New("inspection failed")
	if _, _, err := updates.homeUpgradeRelease(context.Background(), installed,
		func(string, plugin.SourceFormat) (bool, error) { return false, boom }); !errors.Is(err, boom) {
		t.Fatalf("take's error = %v", err)
	}
}
