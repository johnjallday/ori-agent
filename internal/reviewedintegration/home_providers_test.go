package reviewedintegration

import (
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

func TestBuiltInHomeProviderMatchesTheProjectIntegrationThatReferencesIt(t *testing.T) {
	provider, ok := HomeProviderFor(" Music-Project-Management ")
	if !ok {
		t.Fatal("reviewed Home provider is missing")
	}
	// The reviewed project integration references this exact Home program; a
	// provider for any other program could never satisfy it.
	integration, _ := Get("ori_reaper")
	if provider.ProgramID != integration.ExpectedProgramID || provider.HomeSchemaVersion != integration.ExpectedProgramSchema {
		t.Fatalf("Home provider %s/%d does not match the integration's Home %s/%d",
			provider.ProgramID, provider.HomeSchemaVersion, integration.ExpectedProgramID, integration.ExpectedProgramSchema)
	}
	// The fallback is the commit the published tag peels to, not the candidate.
	if provider.MinimumVersion != "0.17.0" || provider.FallbackCommit != "a705b198e60a038d356b271f4a9650813152fe58" ||
		provider.ExpectedProtocol != plugin.SurfaceProtocolVersion {
		t.Fatalf("reviewed Home provider floor drifted: %#v", provider)
	}
	// Every feature music 0.11.0 requires, in the registry's sorted order.
	features0110 := []string{
		plugin.HostFeatureHomeCreationNameV1, plugin.HostFeatureHomeProfileV1, plugin.HostFeatureHomeSheetV1, plugin.HostFeatureIndependentProgramHomesV1,
		plugin.HostFeaturePluginDashboardHomeFillV1, plugin.HostFeaturePluginDashboardHomeLabelsV1, plugin.HostFeaturePluginDashboardListScreenV1,
		plugin.HostFeaturePluginDashboardPageAndTreeV1, plugin.HostFeaturePluginDashboardScreensV1,
		plugin.HostFeaturePluginDashboardTreeV1, plugin.HostFeaturePluginDashboardV1,
		plugin.HostFeatureProjectCardTagsFieldV1, plugin.HostFeatureProjectCardWordsV1, plugin.HostFeatureResourceWorkspacesV1,
	}
	// Music 0.12.0 adds the type's display words, sorted after the creation name.
	features0120 := append([]string{features0110[0], plugin.HostFeatureHomeDisplayWordsV1}, features0110[1:]...)
	// Music 0.13.0 adds the tags field's kinds, sorted just before the tags
	// field itself: sixteen, then the most a manifest might require.
	tagsField := len(features0120) - 3
	if features0120[tagsField] != plugin.HostFeatureProjectCardTagsFieldV1 {
		t.Fatalf("features0120[%d] = %q", tagsField, features0120[tagsField])
	}
	features0130 := append(append(append([]string(nil), features0120[:tagsField]...),
		plugin.HostFeatureProjectCardTagKindsV1), features0120[tagsField:]...)
	// Music 0.14.0 ships the Base's own team: home_project_teams_v1 sorts just
	// before the sheet and template_group_requirements_v1 last. Eighteen.
	const sheet = 3
	if features0130[sheet] != plugin.HostFeatureHomeSheetV1 {
		t.Fatalf("features0130[%d] = %q", sheet, features0130[sheet])
	}
	features0140 := append(append(append(append([]string(nil), features0130[:sheet]...),
		plugin.HostFeatureHomeProjectTeamsV1), features0130[sheet:]...), plugin.HostFeatureTemplateGroupRequirementsV1)
	features0150 := append(slices.Clone(features0140),
		plugin.HostFeatureHomeSetupIntroV1, plugin.HostFeatureHomeOverviewV1, plugin.HostFeatureHomeManagerActionsV1)
	slices.Sort(features0150)
	features0160 := append(slices.Clone(features0150), plugin.HostFeatureHomeStudioQuestionsV1)
	slices.Sort(features0160)
	if !slices.Equal(provider.RequiredHostFeatures, features0160) {
		t.Fatalf("required host features = %v, want %v", provider.RequiredHostFeatures, features0160)
	}
	// A Base can step through these releases when a direct jump is refused.
	// Each earlier floor keeps its exact published commit and requirements.
	if len(provider.EarlierFloors) != 4 {
		t.Fatalf("earlier floors = %#v", provider.EarlierFloors)
	}
	for index, want := range []struct {
		version, commit string
		features        []string
	}{
		// 0.17.0 changed only the Songs page, so its features are 0.16's.
		{"0.16.1", "0f598a2008c479bfe4b3ff92a51b8212121a8854", features0160},
		{"0.15.0", "7890e9bfbd29c3cf685b1dd5e0dc89684c3f4c9a", features0150},
		// 0.10.0 needs the dashboard change and the rename in separate reviews.
		{"0.12.0", "50842eb34da8cd76c329edb2bac84975962d6834", features0120},
		{"0.11.0", "b925062ab9ff82f22abe47298c2e73f8f92d305b", features0110},
	} {
		floor := provider.EarlierFloors[index]
		if floor.Version != want.version || floor.FallbackCommit != want.commit ||
			!slices.Equal(floor.RequiredHostFeatures, want.features) {
			t.Fatalf("earlier floor %d = %#v, want %s at %s", index, floor, want.version, want.commit)
		}
	}
	// Versions compare as numbers, including across the 0.9 to 0.10 boundary.
	for _, older := range []string{"0.9.0", "0.10.0", "0.11.0", "0.12.0", "0.13.0", "0.14.0", "0.15.0", "0.16.0", "0.16.1"} {
		if below, ok := CompareVersions(older, provider.MinimumVersion); !ok || below >= 0 {
			t.Fatalf("%s does not sit below the floor %s", older, provider.MinimumVersion)
		}
	}
	if above, ok := CompareVersions("0.17.1", provider.MinimumVersion); !ok || above <= 0 {
		t.Fatalf("0.17.1 does not sit above the floor %s", provider.MinimumVersion)
	}
	release := provider.ReleaseEntry()
	if release.FallbackSource() != provider.SourceRepository+"#sha="+provider.FallbackCommit ||
		!release.IsPinnedSource(release.FallbackSource()) || !release.IsUnpinnedOfficialSource(provider.SourceRepository+".git") {
		t.Fatalf("release identity = %#v", release)
	}
	if provider.DisplayName != "Music Project Management" {
		t.Fatalf("display name = %q", provider.DisplayName)
	}
}

func TestHomeProvidersNeverAnswerForAProjectIntegration(t *testing.T) {
	for _, provider := range HomeProviders() {
		if _, ok := Get(provider.Key); ok {
			t.Errorf("Home provider key %q is also a project integration", provider.Key)
		}
		if _, ok := ForPlugin(provider.PluginID); ok {
			t.Errorf("Home provider plugin %q is also a project integration", provider.PluginID)
		}
	}
	for _, entry := range All() {
		if _, ok := HomeProviderFor(entry.PluginID); ok {
			t.Errorf("project integration %q is also a Home provider", entry.PluginID)
		}
	}
	integration, _ := Get("ori_reaper")
	collision := HomeProviders()[0]
	collision.PluginID = integration.PluginID
	assertPanics(t, "plugin ID shared with a project integration", func() {
		mustHomeProviders([]HomeProvider{collision}, []Entry{integration})
	})
	duplicate := HomeProviders()[0]
	assertPanics(t, "duplicate Home provider", func() {
		mustHomeProviders([]HomeProvider{duplicate, duplicate}, nil)
	})
}

func TestHomeProviderNormalizationRejectsInvalidEntries(t *testing.T) {
	base := HomeProviders()[0]
	cases := map[string]func(*HomeProvider){
		"empty display name":       func(provider *HomeProvider) { provider.DisplayName = " " },
		"markup display name":      func(provider *HomeProvider) { provider.DisplayName = "<b>Home</b>" },
		"url display name":         func(provider *HomeProvider) { provider.DisplayName = "https://example.invalid" },
		"multi-line display name":  func(provider *HomeProvider) { provider.DisplayName = "Home\nProvider" },
		"missing program":          func(provider *HomeProvider) { provider.ProgramID = "" },
		"missing Home schema":      func(provider *HomeProvider) { provider.HomeSchemaVersion = 0 },
		"missing protocol":         func(provider *HomeProvider) { provider.ExpectedProtocol = 0 },
		"invalid floor":            func(provider *HomeProvider) { provider.MinimumVersion = "latest" },
		"non-GitHub repository":    func(provider *HomeProvider) { provider.SourceRepository = "https://example.invalid/home" },
		"other format":             func(provider *HomeProvider) { provider.SourceFormat = plugin.FormatCodex },
		"short fallback commit":    func(provider *HomeProvider) { provider.FallbackCommit = "5f748d2" },
		"ready without a fallback": func(provider *HomeProvider) { provider.FallbackCommit = "" },
		"no host features":         func(provider *HomeProvider) { provider.RequiredHostFeatures = nil },
		"duplicate host feature": func(provider *HomeProvider) {
			provider.RequiredHostFeatures = []string{"independent_program_homes_v1", "independent_program_homes_v1"}
		},
		"more host features than a manifest may require": func(provider *HomeProvider) {
			provider.RequiredHostFeatures = nil
			for index := 0; index <= MaxHomeProviderHostFeatures; index++ {
				provider.RequiredHostFeatures = append(provider.RequiredHostFeatures, "feature_"+string(rune('a'+index))+"_v1")
			}
		},
		"missing publisher": func(provider *HomeProvider) { provider.PublisherLabel = "" },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			provider := base.Clone()
			mutate(&provider)
			if _, err := normalizeHomeProvider(provider); err == nil {
				t.Fatal("invalid Home provider was accepted")
			}
		})
	}
	if _, err := normalizeHomeProvider(base.Clone()); err != nil {
		t.Fatalf("built-in Home provider no longer normalizes: %v", err)
	}
}

func TestHomeProviderCheckReleaseAcceptsOnlyTheReviewedHome(t *testing.T) {
	provider := HomeProviders()[0]
	version := provider.MinimumVersion
	source := provider.ReleaseEntry().PinnedSource(strings.Repeat("a", 40))
	// What each release requires, in its manifest's own order: 0.8.0 ends with
	// the tree, 0.9.0 adds the card's Tags field, 0.10.0 the Songs page,
	// 0.11.0 the page's read of how the filling in stands, 0.12.0 the type's
	// display words, 0.13.0 the tags field's kinds and 0.14.0 the two features
	// of the Base's own team. 0.15.0 adds the three experience features.
	shape080 := []string{
		plugin.HostFeatureIndependentProgramHomesV1, plugin.HostFeatureHomeProfileV1,
		plugin.HostFeatureResourceWorkspacesV1, plugin.HostFeatureProjectCardWordsV1, plugin.HostFeatureHomeCreationNameV1,
		plugin.HostFeatureHomeSheetV1, plugin.HostFeaturePluginDashboardTreeV1,
	}
	shape090 := append(append([]string(nil), shape080...), plugin.HostFeatureProjectCardTagsFieldV1)
	shape0100 := append(append([]string(nil), shape090...),
		plugin.HostFeaturePluginDashboardV1, plugin.HostFeaturePluginDashboardPageAndTreeV1,
		plugin.HostFeaturePluginDashboardHomeLabelsV1, plugin.HostFeaturePluginDashboardScreensV1,
		plugin.HostFeaturePluginDashboardListScreenV1)
	shape0110 := append(append([]string(nil), shape0100...), plugin.HostFeaturePluginDashboardHomeFillV1)
	shape0120 := append(append([]string(nil), shape0110...), plugin.HostFeatureHomeDisplayWordsV1)
	shape0130 := append(append([]string(nil), shape0120...), plugin.HostFeatureProjectCardTagKindsV1)
	shape0140 := append(append([]string(nil), shape0130...),
		plugin.HostFeatureTemplateGroupRequirementsV1, plugin.HostFeatureHomeProjectTeamsV1)
	shape0150 := append(slices.Clone(shape0140),
		plugin.HostFeatureHomeSetupIntroV1, plugin.HostFeatureHomeOverviewV1, plugin.HostFeatureHomeManagerActionsV1)
	shape0160 := append(slices.Clone(shape0150), plugin.HostFeatureHomeStudioQuestionsV1)
	loadable := func() (plugin.PluginDescriptor, plugin.TrustReport) {
		descriptor := plugin.PluginDescriptor{
			Name: provider.PluginID, Version: version, SourceLocation: source, SourceFormat: provider.SourceFormat,
			Skills: []plugin.SkillSpec{{Name: provider.PluginID}},
			WorkspaceSurfaces: &plugin.SurfaceContribution{
				Name: provider.PluginID, Version: version,
				Protocol:              plugin.ProtocolRange{Min: 1, Max: 1},
				RequiresHostFeatures:  slices.Clone(shape0160),
				AssistantProgramHomes: []projecttemplates.AssistantProgramHome{{ID: provider.ProgramID, SchemaVersion: provider.HomeSchemaVersion, Version: 1}},
			},
		}
		return descriptor, plugin.TrustReport{Name: provider.PluginID, Format: provider.SourceFormat}
	}
	descriptor, report := loadable()
	if got := provider.CheckRelease(version, source, descriptor, report, nil); got != ReleaseLoadable {
		t.Fatalf("reviewed Home release = %v, want loadable", got)
	}

	// Each requirement matters even when every other feature is present.
	for _, missing := range shape0160 {
		t.Run("missing "+missing, func(t *testing.T) {
			d, r := loadable()
			d.WorkspaceSurfaces.RequiresHostFeatures = slices.DeleteFunc(d.WorkspaceSurfaces.RequiresHostFeatures,
				func(feature string) bool { return feature == missing })
			if got := provider.CheckRelease(version, source, d, r, nil); got != ReleaseRejected {
				t.Fatalf("release without %s = %v, want rejected", missing, got)
			}
		})
	}

	cases := map[string]struct {
		mutate func(*plugin.PluginDescriptor, *plugin.TrustReport)
		want   ReleaseCheck
	}{
		"another plugin":       {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) { d.Name = "other" }, ReleaseRejected},
		"another version":      {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) { d.Version = "0.6.0" }, ReleaseRejected},
		"another source":       {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) { d.SourceLocation = "elsewhere" }, ReleaseRejected},
		"trust report differs": {func(_ *plugin.PluginDescriptor, r *plugin.TrustReport) { r.Name = "other" }, ReleaseRejected},
		"no contribution":      {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) { d.WorkspaceSurfaces = nil }, ReleaseRejected},
		"newer protocol": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.Protocol = plugin.ProtocolRange{Min: 2, Max: 2}
		}, ReleaseNeedsNewerHost},
		"missing host feature": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.RequiresHostFeatures = nil
		}, ReleaseRejected},
		"missing the profile feature the floor requires": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.RequiresHostFeatures = []string{plugin.HostFeatureIndependentProgramHomesV1}
		}, ReleaseRejected},
		"a 0.3.0-shaped release without the card words feature": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.RequiresHostFeatures = []string{plugin.HostFeatureIndependentProgramHomesV1, plugin.HostFeatureHomeProfileV1}
		}, ReleaseRejected},
		"previous four-feature manifest at the new version": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.RequiresHostFeatures = []string{plugin.HostFeatureIndependentProgramHomesV1,
				plugin.HostFeatureHomeProfileV1, plugin.HostFeatureResourceWorkspacesV1, plugin.HostFeatureProjectCardWordsV1}
		}, ReleaseRejected},
		"previous five-feature manifest at the new version": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.RequiresHostFeatures = []string{plugin.HostFeatureIndependentProgramHomesV1,
				plugin.HostFeatureHomeProfileV1, plugin.HostFeatureResourceWorkspacesV1, plugin.HostFeatureProjectCardWordsV1,
				plugin.HostFeatureHomeCreationNameV1}
		}, ReleaseRejected},
		// A 0.7.0-shaped release (the sheet, no tree) cannot pass as the 0.8.0
		// floor (home-song-tree 4.4).
		"previous six-feature manifest at the new version": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.RequiresHostFeatures = []string{plugin.HostFeatureIndependentProgramHomesV1,
				plugin.HostFeatureHomeProfileV1, plugin.HostFeatureResourceWorkspacesV1, plugin.HostFeatureProjectCardWordsV1,
				plugin.HostFeatureHomeCreationNameV1, plugin.HostFeatureHomeSheetV1}
		}, ReleaseRejected},
		// Neither the 0.8.0 shape (the tree) nor the 0.9.0 shape (the tree and
		// the Tags field) has the Songs page, so neither passes as the floor.
		"previous seven-feature manifest at the new version": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.RequiresHostFeatures = append([]string(nil), shape080...)
		}, ReleaseRejected},
		"previous eight-feature manifest at the new version": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.RequiresHostFeatures = append([]string(nil), shape090...)
		}, ReleaseRejected},
		// The page without the feature that lets it stand in for Ori's own
		// Songs button is not the reviewed release either.
		"the page without the list screen": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.RequiresHostFeatures = append([]string(nil), shape0100[:len(shape0100)-1]...)
		}, ReleaseRejected},
		// The 0.10.0 shape draws the page but cannot read how the filling in
		// stands or ask for Ori's question, so it cannot pass as the 0.11.0 floor.
		"previous thirteen-feature manifest at the new version": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.RequiresHostFeatures = append([]string(nil), shape0100...)
		}, ReleaseRejected},
		// The 0.11.0 shape still says Home in its display words and lacks the
		// feature that reviews them, so it cannot pass as the 0.12.0 floor.
		"previous fourteen-feature manifest at the new version": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.RequiresHostFeatures = append([]string(nil), shape0110...)
		}, ReleaseRejected},
		// The 0.12.0 shape declares no tag kinds, so it cannot pass as the 0.13.0
		// floor.
		"previous fifteen-feature manifest at the new version": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.RequiresHostFeatures = append([]string(nil), shape0120...)
		}, ReleaseRejected},
		// The 0.13.0 shape requires neither feature of the Base's own team, so
		// it cannot pass as the 0.14.0 floor.
		"previous sixteen-feature manifest at the new version": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.RequiresHostFeatures = append([]string(nil), shape0130...)
		}, ReleaseRejected},
		"previous eighteen-feature manifest at the new version": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.RequiresHostFeatures = slices.Clone(shape0140)
		}, ReleaseRejected},
		"previous twenty-one-feature manifest at the new version": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.RequiresHostFeatures = slices.Clone(shape0150)
		}, ReleaseRejected},
		"another Home": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.AssistantProgramHomes[0].ID = "another-home"
		}, ReleaseRejected},
		"second Home": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.AssistantProgramHomes = append(d.WorkspaceSurfaces.AssistantProgramHomes, projecttemplates.AssistantProgramHome{ID: "second", SchemaVersion: 1})
		}, ReleaseRejected},
		"runs a service": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.WorkspaceSurfaces.Services = []plugin.ContributedService{{ID: "service"}}
		}, ReleaseRejected},
		"adds an MCP server": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.MCPServers = []plugin.MCPServerSpec{{Name: "server"}}
		}, ReleaseRejected},
		"contributes a blueprint": {func(d *plugin.PluginDescriptor, _ *plugin.TrustReport) {
			d.ResolvedBlueprints = []plugin.ResolvedBlueprint{{ID: "project"}}
		}, ReleaseRejected},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			descriptor, report := loadable()
			tc.mutate(&descriptor, &report)
			if got := provider.CheckRelease(version, source, descriptor, report, nil); got != tc.want {
				t.Fatalf("CheckRelease = %v, want %v", got, tc.want)
			}
		})
	}

	if got := provider.CheckRelease(version, source, plugin.PluginDescriptor{}, plugin.TrustReport{}, errors.New("clone failed")); got != ReleaseRejected {
		t.Fatalf("failed read = %v, want rejected", got)
	}
}

// A reviewed Base package may ship one team for its own Base, and only with
// home_project_teams_v1 (plain-song-team). Every other blueprint is refused as
// before, and so is a team that is not resolved, joins another Base or brings
// a capability.
func TestHomeProviderCheckReleaseAcceptsTheBasesOwnTeamOnlyWithTheFeature(t *testing.T) {
	provider := HomeProviders()[0]
	version := provider.MinimumVersion
	source := provider.ReleaseEntry().PinnedSource(strings.Repeat("b", 40))
	// The floor still includes both features of the Base's own team.
	features := slices.Clone(provider.RequiredHostFeatures)
	for _, feature := range []string{plugin.HostFeatureTemplateGroupRequirementsV1, plugin.HostFeatureHomeProjectTeamsV1} {
		if !slices.Contains(features, feature) {
			t.Fatalf("the floor does not require %s: %v", feature, features)
		}
	}
	withTeam := func() (plugin.PluginDescriptor, plugin.TrustReport) {
		team := projecttemplates.Template{AssistantProject: &projecttemplates.AssistantProjectDeclaration{
			SchemaVersion: 1, Version: 1, ID: "plain-song-team",
			Home: projecttemplates.AssistantProjectHomeReference{
				ProviderPluginID: provider.PluginID, ProgramID: provider.ProgramID, HomeSchemaVersion: provider.HomeSchemaVersion,
				MinHomeVersion: 1, MaxHomeVersion: 1,
			},
		}}
		descriptor := plugin.PluginDescriptor{
			Name: provider.PluginID, Version: version, SourceLocation: source, SourceFormat: provider.SourceFormat,
			ResolvedBlueprints: []plugin.ResolvedBlueprint{{ID: "plain-song", Version: 1, Template: team}},
			WorkspaceSurfaces: &plugin.SurfaceContribution{
				Name: provider.PluginID, Version: version, Protocol: plugin.ProtocolRange{Min: 1, Max: 1},
				RequiresHostFeatures:  slices.Clone(features),
				Blueprints:            []plugin.ContributedBlueprint{{ID: "plain-song", Version: 1}},
				AssistantProgramHomes: []projecttemplates.AssistantProgramHome{{ID: provider.ProgramID, SchemaVersion: provider.HomeSchemaVersion, Version: 1}},
			},
		}
		return descriptor, plugin.TrustReport{Name: provider.PluginID, Format: provider.SourceFormat}
	}
	descriptor, report := withTeam()
	if got := provider.CheckRelease(version, source, descriptor, report, nil); got != ReleaseLoadable {
		t.Fatalf("a release with the Base's own team = %v, want loadable", got)
	}
	cases := map[string]func(*plugin.PluginDescriptor){
		"without the feature": func(d *plugin.PluginDescriptor) {
			d.WorkspaceSurfaces.RequiresHostFeatures = slices.DeleteFunc(d.WorkspaceSurfaces.RequiresHostFeatures,
				func(feature string) bool { return feature == plugin.HostFeatureHomeProjectTeamsV1 })
		},
		"not resolved": func(d *plugin.PluginDescriptor) { d.ResolvedBlueprints = nil },
		"a team for another provider's Base": func(d *plugin.PluginDescriptor) {
			d.ResolvedBlueprints[0].Template.AssistantProject.Home.ProviderPluginID = "reaper-plugin"
		},
		"a team for another Base": func(d *plugin.PluginDescriptor) {
			d.ResolvedBlueprints[0].Template.AssistantProject.Home.ProgramID = "another-base"
		},
		"a blueprint with no team": func(d *plugin.PluginDescriptor) {
			d.ResolvedBlueprints[0].Template.AssistantProject = nil
		},
		"a capability": func(d *plugin.PluginDescriptor) {
			d.WorkspaceSurfaces.Blueprints[0].Capabilities = []string{"live-control"}
		},
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			descriptor, report := withTeam()
			mutate(&descriptor)
			if got := provider.CheckRelease(version, source, descriptor, report, nil); got != ReleaseRejected {
				t.Fatalf("CheckRelease = %v, want rejected", got)
			}
		})
	}
}

// A release that adds a profile card asks for one more host feature. It is
// still the reviewed Home: the registry's features are a floor, not a list.
func TestHomeProviderCheckReleaseAcceptsAReleaseThatDeclaresAProfile(t *testing.T) {
	provider := HomeProviders()[0]
	const version = "0.7.0"
	source := provider.ReleaseEntry().PinnedSource(strings.Repeat("a", 40))
	descriptor := plugin.PluginDescriptor{
		Name: provider.PluginID, Version: version, SourceLocation: source, SourceFormat: provider.SourceFormat,
		WorkspaceSurfaces: &plugin.SurfaceContribution{
			Name: provider.PluginID, Version: version, Protocol: plugin.ProtocolRange{Min: 1, Max: 1},
			RequiresHostFeatures: append(append([]string(nil), provider.RequiredHostFeatures...), "a_future_feature_v1"),
			AssistantProgramHomes: []projecttemplates.AssistantProgramHome{{
				ID: provider.ProgramID, SchemaVersion: provider.HomeSchemaVersion, Version: 1,
				HomeProfile: &projecttemplates.HomeProfileDeclaration{SchemaVersion: 1, Title: "Your studio"},
			}},
		},
	}
	report := plugin.TrustReport{Name: provider.PluginID, Format: provider.SourceFormat}
	if got := provider.CheckRelease(version, source, descriptor, report, nil); got != ReleaseLoadable {
		t.Fatalf("release with a profile = %v, want loadable", got)
	}
	// A build without the feature fails the read with host_feature_unsupported
	// and falls back to an older release instead of rejecting the provider.
	older := &plugin.ContributionError{Code: plugin.CodeHostFeatureUnsupported}
	if got := provider.CheckRelease(version, source, plugin.PluginDescriptor{}, plugin.TrustReport{}, older); got != ReleaseNeedsNewerHost {
		t.Fatalf("older host = %v, want needs newer host", got)
	}
}

func assertPanics(t *testing.T, name string, fn func()) {
	t.Helper()
	defer func() {
		if recover() == nil {
			t.Errorf("%s: expected a panic", name)
		}
	}()
	fn()
}
