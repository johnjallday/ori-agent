package reviewedintegration

import (
	"errors"
	"sort"
	"strings"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/specialist"
)

// MaxHomeProviders bounds the built-in Home provider allowlist.
const MaxHomeProviders = 16

// MaxHomeProviderHostFeatures bounds the host features one reviewed floor
// names. It is the most a package's own manifest may require (the plugin
// loader's limit), so a floor can name every feature its release does.
const MaxHomeProviderHostFeatures = plugin.MaxRequiredHostFeatures

// HomeProvider is one host-reviewed plugin that contributes an independent
// Assistant Program Home and nothing a project runs: no service, MCP server,
// capability or platform artifact, and no blueprint except, with
// home_project_teams_v1, one team for its own Base that runs nothing
// (independent-program-homes.md §3.6). A project blueprint names its Home provider
// only by plugin ID. This allowlist is what lets Ori offer to install that
// provider from a reviewed release instead of sending the user to find it.
//
// It is deliberately separate from Entry. An Entry describes a project
// integration and drives install quests, setup journeys, and blueprint checks;
// a Home provider takes part in none of those.
type HomeProvider struct {
	Key      string
	PluginID string
	// DisplayName is inert plain-text copy naming the plugin to the user.
	DisplayName          string
	MinimumVersion       string
	SourceRepository     string
	FallbackCommit       string
	SourceFormat         plugin.SourceFormat
	PublisherLabel       string
	SourceLabel          string
	ProgramID            string
	HomeSchemaVersion    int
	RequiredHostFeatures []string
	ExpectedProtocol     int
	ReleaseReady         bool
	// EarlierFloors are floors this provider moved past, newest first. Only the
	// reviewed Base upgrade may offer one, and only to a Base installed below
	// MinimumVersion: an upgrade refuses some releases taken together (a
	// wording release with a changed dashboard), so a Base on an old release
	// needs the release between to move forward. Each is checked against its
	// own features, as the floor it was. Written only by floor PRs.
	EarlierFloors []HomeProviderFloor
}

// MaxHomeProviderEarlierFloors bounds the floors a provider keeps after moving
// past them, so one upgrade read inspects a bounded number of releases.
const MaxHomeProviderEarlierFloors = 4

// HomeProviderFloor is one floor a provider moved past: the release's
// version, the commit it was verified at, and the host features it requires.
type HomeProviderFloor struct {
	Version              string
	FallbackCommit       string
	RequiredHostFeatures []string
}

// AtEarlierFloor is the provider as it was when floor was its floor: that
// version, commit and feature list, and no earlier floors. The Base upgrade
// resolves and checks an earlier floor's release through it.
func (provider HomeProvider) AtEarlierFloor(floor HomeProviderFloor) HomeProvider {
	provider = provider.Clone()
	provider.MinimumVersion, provider.FallbackCommit = floor.Version, floor.FallbackCommit
	provider.RequiredHostFeatures = append([]string(nil), floor.RequiredHostFeatures...)
	provider.EarlierFloors = nil
	return provider
}

// ReleaseEntry carries only the provider's release identity — key, plugin,
// repository, floor, fallback commit, and format — in the shape the release
// resolver and the source classifiers read. It is not a project integration
// and must never be passed to anything that checks blueprints or platforms.
func (provider HomeProvider) ReleaseEntry() Entry {
	return Entry{
		Key: provider.Key, PluginID: provider.PluginID, DisplayName: provider.DisplayName,
		MinimumVersion: provider.MinimumVersion, SourceRepository: provider.SourceRepository,
		FallbackCommit: provider.FallbackCommit, SourceFormat: provider.SourceFormat,
		PublisherLabel: provider.PublisherLabel, SourceLabel: provider.SourceLabel,
		ReleaseReady: provider.ReleaseReady,
	}
}

func (provider HomeProvider) Clone() HomeProvider {
	provider.RequiredHostFeatures = append([]string(nil), provider.RequiredHostFeatures...)
	if provider.EarlierFloors != nil {
		floors := make([]HomeProviderFloor, len(provider.EarlierFloors))
		for index, floor := range provider.EarlierFloors {
			floor.RequiredHostFeatures = append([]string(nil), floor.RequiredHostFeatures...)
			floors[index] = floor
		}
		provider.EarlierFloors = floors
	}
	return provider
}

// HomeProviderFor returns the reviewed Home provider with this plugin ID.
func HomeProviderFor(pluginID string) (HomeProvider, bool) {
	pluginID = strings.ToLower(strings.TrimSpace(pluginID))
	for _, provider := range builtInHomeProviders {
		if provider.PluginID == pluginID {
			return provider.Clone(), true
		}
	}
	return HomeProvider{}, false
}

// HomeProviders returns every reviewed Home provider.
func HomeProviders() []HomeProvider {
	providers := make([]HomeProvider, len(builtInHomeProviders))
	for index := range builtInHomeProviders {
		providers[index] = builtInHomeProviders[index].Clone()
	}
	return providers
}

// ReleaseCheck classifies one inspected Home provider release.
type ReleaseCheck int

const (
	// ReleaseLoadable means this build can install the release as reviewed.
	ReleaseLoadable ReleaseCheck = iota
	// ReleaseNeedsNewerHost means the release asks for a protocol or host
	// feature this build lacks. An older release is worth trying.
	ReleaseNeedsNewerHost
	// ReleaseRejected means the release is not the reviewed provider: a failed
	// read, another plugin, or a contribution beyond a Home. Nothing older is
	// tried in its place.
	ReleaseRejected
)

// CheckRelease verifies one inspected release against the reviewed provider.
// The release must be exactly the plugin, version, source, and format that
// were resolved, and must contribute exactly the reviewed Home and nothing a
// project runs.
func (provider HomeProvider) CheckRelease(version, source string, descriptor plugin.PluginDescriptor, report plugin.TrustReport, inspectErr error) ReleaseCheck {
	if inspectErr != nil {
		if plugin.ContributionErrorIs(inspectErr, plugin.CodeHostFeatureUnsupported) ||
			plugin.ContributionErrorIs(inspectErr, plugin.CodeProtocolIncompatible) {
			return ReleaseNeedsNewerHost
		}
		return ReleaseRejected
	}
	if descriptor.Name != provider.PluginID || descriptor.Version != version ||
		descriptor.SourceLocation != source || descriptor.SourceFormat != provider.SourceFormat ||
		report.Name != provider.PluginID || report.Format != provider.SourceFormat {
		return ReleaseRejected
	}
	contribution := descriptor.WorkspaceSurfaces
	if contribution == nil || contribution.Name != provider.PluginID || contribution.Version != version {
		return ReleaseRejected
	}
	if contribution.Protocol.Min > provider.ExpectedProtocol ||
		(contribution.Protocol.Max != 0 && contribution.Protocol.Max < provider.ExpectedProtocol) {
		return ReleaseNeedsNewerHost
	}
	for _, feature := range provider.RequiredHostFeatures {
		if !containsString(contribution.RequiresHostFeatures, feature) {
			return ReleaseRejected
		}
	}
	if len(descriptor.MCPServers) != 0 || !provider.shipsOnlyItsOwnTeam(descriptor) ||
		len(contribution.Services) != 0 || len(contribution.Capabilities) != 0 ||
		len(contribution.SetupQuests) != 0 || len(report.Unsupported) != 0 {
		return ReleaseRejected
	}
	homes := 0
	for _, home := range contribution.AssistantProgramHomes {
		if home.ID == provider.ProgramID && home.SchemaVersion == provider.HomeSchemaVersion {
			homes++
		}
	}
	if homes != 1 || len(contribution.AssistantProgramHomes) != 1 {
		return ReleaseRejected
	}
	return ReleaseLoadable
}

// shipsOnlyItsOwnTeam reports whether every blueprint the release ships is the
// reviewed Base's own team (home_project_teams_v1). A release with none passes.
// One with any must require the feature and be an inspected descriptor whose
// blueprints were resolved, so the plugin loader has already held each team to
// "runs nothing" (plugin.ResolvePluginBlueprints); here each must also join
// this provider's own reviewed Base and install no capability.
func (provider HomeProvider) shipsOnlyItsOwnTeam(descriptor plugin.PluginDescriptor) bool {
	contribution := descriptor.WorkspaceSurfaces
	if len(contribution.Blueprints) == 0 && len(descriptor.ResolvedBlueprints) == 0 {
		return true
	}
	if !containsString(contribution.RequiresHostFeatures, plugin.HostFeatureHomeProjectTeamsV1) ||
		len(descriptor.ResolvedBlueprints) != len(contribution.Blueprints) {
		return false
	}
	for _, blueprint := range contribution.Blueprints {
		if len(blueprint.Capabilities) != 0 {
			return false
		}
	}
	for _, blueprint := range descriptor.ResolvedBlueprints {
		if !plugin.IsOwnHomeTeam(provider.PluginID, blueprint.Template) ||
			blueprint.Template.AssistantProject.Home.ProgramID != provider.ProgramID ||
			blueprint.Template.AssistantProject.Home.HomeSchemaVersion != provider.HomeSchemaVersion {
			return false
		}
	}
	return true
}

func containsString(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func normalizeHomeProvider(provider HomeProvider) (HomeProvider, error) {
	provider.Key = strings.ToLower(strings.TrimSpace(provider.Key))
	provider.PluginID = strings.ToLower(strings.TrimSpace(provider.PluginID))
	provider.DisplayName = strings.TrimSpace(provider.DisplayName)
	provider.MinimumVersion = strings.TrimSpace(provider.MinimumVersion)
	provider.SourceRepository = strings.TrimSuffix(strings.TrimSpace(provider.SourceRepository), "/")
	provider.FallbackCommit = strings.ToLower(strings.TrimSpace(provider.FallbackCommit))
	provider.PublisherLabel = strings.TrimSpace(provider.PublisherLabel)
	provider.SourceLabel = strings.TrimSpace(provider.SourceLabel)
	provider.ProgramID = strings.ToLower(strings.TrimSpace(provider.ProgramID))
	if specialist.ValidateSetupJourneyText("display_name", provider.DisplayName, MaxDisplayNameBytes) != nil ||
		strings.ContainsAny(provider.DisplayName, "\n\t") {
		return HomeProvider{}, errors.New("reviewed Base provider display name is invalid")
	}
	if !registryIDPattern.MatchString(provider.Key) || !registryIDPattern.MatchString(provider.PluginID) ||
		!registryIDPattern.MatchString(provider.ProgramID) || !versionPattern.MatchString(provider.MinimumVersion) ||
		provider.PublisherLabel == "" || len(provider.PublisherLabel) > 100 ||
		provider.SourceLabel == "" || len(provider.SourceLabel) > 200 ||
		!strings.HasPrefix(provider.SourceRepository, "https://github.com/") ||
		provider.SourceFormat != plugin.FormatClaude || provider.HomeSchemaVersion <= 0 || provider.ExpectedProtocol <= 0 {
		return HomeProvider{}, errors.New("reviewed Base provider is invalid")
	}
	if provider.FallbackCommit != "" && !ValidCommit(provider.FallbackCommit) {
		return HomeProvider{}, errors.New("reviewed Base provider fallback commit is invalid")
	}
	if provider.ReleaseReady && provider.FallbackCommit == "" {
		return HomeProvider{}, errors.New("release-ready reviewed Base provider has no fallback commit")
	}
	features, err := normalizeHostFeatures(provider.RequiredHostFeatures)
	if err != nil {
		return HomeProvider{}, err
	}
	provider.RequiredHostFeatures = features
	// Earlier floors: each below the one after it (the floor first), with a
	// verified commit and a feature list the newer floor's contains.
	if len(provider.EarlierFloors) > MaxHomeProviderEarlierFloors {
		return HomeProvider{}, errors.New("reviewed Base provider keeps too many earlier floors")
	}
	newer, newerFeatures := provider.MinimumVersion, provider.RequiredHostFeatures
	for index := range provider.EarlierFloors {
		floor := &provider.EarlierFloors[index]
		floor.Version = strings.TrimSpace(floor.Version)
		floor.FallbackCommit = strings.ToLower(strings.TrimSpace(floor.FallbackCommit))
		if order, comparable := CompareVersions(floor.Version, newer); !versionPattern.MatchString(floor.Version) || !comparable || order >= 0 {
			return HomeProvider{}, errors.New("reviewed Base provider earlier floors must be older than the floor, newest first")
		}
		if !ValidCommit(floor.FallbackCommit) {
			return HomeProvider{}, errors.New("reviewed Base provider earlier floor commit is invalid")
		}
		if floor.RequiredHostFeatures, err = normalizeHostFeatures(floor.RequiredHostFeatures); err != nil {
			return HomeProvider{}, err
		}
		for _, feature := range floor.RequiredHostFeatures {
			if !containsString(newerFeatures, feature) {
				return HomeProvider{}, errors.New("reviewed Base provider earlier floor requires a feature a newer floor does not")
			}
		}
		newer, newerFeatures = floor.Version, floor.RequiredHostFeatures
	}
	return provider, nil
}

// normalizeHostFeatures checks a floor's feature list: 1 to the bound, each a
// registry id, none twice; sorted.
func normalizeHostFeatures(features []string) ([]string, error) {
	if len(features) == 0 || len(features) > MaxHomeProviderHostFeatures {
		return nil, errors.New("reviewed Base provider compatibility bounds are invalid")
	}
	normalized := make([]string, 0, len(features))
	seen := make(map[string]struct{}, len(features))
	for _, feature := range features {
		feature = strings.ToLower(strings.TrimSpace(feature))
		if !registryIDPattern.MatchString(feature) {
			return nil, errors.New("reviewed Base provider host feature is invalid")
		}
		if _, duplicate := seen[feature]; duplicate {
			return nil, errors.New("reviewed Base provider host feature is duplicated")
		}
		seen[feature] = struct{}{}
		normalized = append(normalized, feature)
	}
	sort.Strings(normalized)
	return normalized, nil
}

// mustHomeProviders validates the built-in list. A provider may not share a
// key or plugin ID with a project integration: one plugin is reviewed as one
// kind of thing, so no lookup can answer for both.
func mustHomeProviders(providers []HomeProvider, integrations []Entry) []HomeProvider {
	if len(providers) > MaxHomeProviders {
		panic("invalid built-in reviewed Base provider list size")
	}
	taken := make(map[string]struct{}, 2*(len(providers)+len(integrations)))
	for _, entry := range integrations {
		taken["key:"+entry.Key] = struct{}{}
		taken["plugin:"+entry.PluginID] = struct{}{}
	}
	normalized := make([]HomeProvider, len(providers))
	for index, provider := range providers {
		value, err := normalizeHomeProvider(provider)
		if err != nil {
			panic("invalid built-in reviewed Base provider")
		}
		for _, claim := range []string{"key:" + value.Key, "plugin:" + value.PluginID} {
			if _, duplicate := taken[claim]; duplicate {
				panic("duplicate built-in reviewed Base provider")
			}
			taken[claim] = struct{}{}
		}
		normalized[index] = value
	}
	sort.Slice(normalized, func(i, j int) bool { return normalized[i].Key < normalized[j].Key })
	return normalized
}
