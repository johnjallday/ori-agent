package server

import (
	"context"
	"errors"
	"os"

	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/personalassistanthttp"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
)

// folderHomeProviderSetup uses the same host-reviewed release resolver as
// blueprint recovery. A request can name only a confirmed offer, not a source
// URL or plugin ID. Preview and install both re-verify the release.
type folderHomeProviderSetup struct{ builder *ServerBuilder }

// homeProviderPreviewError is ErrFolderOutcomeUnavailable with what the preview
// found, for the log. Its text is fixed wording that names no path, and its
// message to a caller is the unavailable outcome's own.
type homeProviderPreviewError string

func (e homeProviderPreviewError) Error() string {
	return personalassistant.ErrFolderOutcomeUnavailable.Error()
}
func (e homeProviderPreviewError) Unwrap() error {
	return personalassistant.ErrFolderOutcomeUnavailable
}

// homeProviderPreviewDetail is what a failed preview found, or "" when the
// failure carries no detail.
func homeProviderPreviewDetail(err error) string {
	var preview homeProviderPreviewError
	if errors.As(err, &preview) {
		return string(preview)
	}
	return ""
}

func (s folderHomeProviderSetup) Preview(ctx context.Context, key string) (personalassistanthttp.FolderHomeProviderPreview, error) {
	result, _, err := s.previewHome(ctx, key)
	return result, err
}

// providerHome is the one Home a provider's declaration contributes and the
// reviewed entry names (the same test CheckRelease applies to a release), or
// nil when there is not exactly that one.
func providerHome(contribution *plugin.SurfaceContribution, provider reviewedintegration.HomeProvider) *projecttemplates.AssistantProgramHome {
	if contribution == nil {
		return nil
	}
	var found *projecttemplates.AssistantProgramHome
	for i := range contribution.AssistantProgramHomes {
		home := &contribution.AssistantProgramHomes[i]
		if home.ID != provider.ProgramID || home.SchemaVersion != provider.HomeSchemaVersion {
			continue
		}
		if found != nil {
			return nil
		}
		found = home
	}
	return found
}

// previewHome is Preview, and also hands back the Home the reviewed release
// declares (nil when it cannot be told), which Preview already inspects to
// verify the release: the folder card names the agents that Home will hire
// from it before the plugin is installed. An installed development copy is
// read from its own record. Nothing here installs, enables or writes.
func (s folderHomeProviderSetup) previewHome(ctx context.Context, key string) (personalassistanthttp.FolderHomeProviderPreview, *projecttemplates.AssistantProgramHome, error) {
	b := s.builder
	if b == nil || b.server == nil || b.server.reviewedReleases == nil || b.pluginHandler == nil {
		return personalassistanthttp.FolderHomeProviderPreview{}, nil, homeProviderPreviewError("the reviewed release reader is not available")
	}
	var provider *reviewedintegration.HomeProvider
	for _, entry := range reviewedintegration.HomeProviders() {
		if entry.Key == key {
			copy := entry
			provider = &copy
			break
		}
	}
	if provider == nil {
		return personalassistanthttp.FolderHomeProviderPreview{}, nil, homeProviderPreviewError("the provider is not a reviewed one")
	}
	result := personalassistanthttp.FolderHomeProviderPreview{
		PluginID: provider.PluginID,
	}
	if source := os.Getenv("ORI_REVIEWED_HOME_PROVIDER_DEV_SOURCE"); source != "" {
		installed, err := b.pluginHandler.Manager().List()
		if err != nil {
			return result, nil, homeProviderPreviewError("installed plugins could not be listed")
		}
		for _, entry := range installed {
			if folderHomeDevelopmentReady(entry, *provider, source) {
				result.Installed, result.Ready, result.DevelopmentCopy, result.Version = true, true, true, entry.Version
				return result, plugin.VerifiedSetupHome(entry, providerHome(entry.WorkspaceSurfaces, *provider)), nil
			}
		}
	}
	release, ok, err := b.server.reviewedReleases.homeProviderInstall(ctx, *provider)
	if err != nil {
		// The resolver's own error is worded for its caller and is not repeated.
		return personalassistanthttp.FolderHomeProviderPreview{}, nil, homeProviderPreviewError("the reviewed release could not be verified")
	}
	if !ok {
		return personalassistanthttp.FolderHomeProviderPreview{}, nil, homeProviderPreviewError("no reviewed release this build can install")
	}
	result.Version, result.Source, result.Disclosure = release.version, release.source, release.report
	// The release is what a Set it up installs, or updates to, before it creates
	// the Home; an installed copy at that same commit declares the same Home.
	declared := providerHome(release.surfaces, *provider)
	installed, err := b.pluginHandler.Manager().List()
	if err != nil {
		return personalassistanthttp.FolderHomeProviderPreview{}, nil, homeProviderPreviewError("installed plugins could not be listed")
	}
	for _, entry := range installed {
		if entry.Name != provider.PluginID {
			continue
		}
		switch classifyInstalledHomeProvider(entry, release, *provider) {
		case installedHomeProviderCurrent:
			result.Installed, result.Ready = true, entry.Enabled
		case installedHomeProviderOlder:
			// An older reviewed release is updated to this one on confirm. The
			// replacement guard still refuses it while a Home is pinned to it, so
			// the preview names that Home rather than promising the update.
			result.Installed, result.Update, result.InstalledVersion = true, true, entry.Version
			if refusal := homeUpgradeBlocking(b.workspaceStore, entry, release.version); refusal != nil {
				result.HomeUpgrade = &personalassistant.FolderHomeLink{Name: refusal.HomeName, Route: refusal.HomePath}
			}
		default:
			// A plugin with this name alone is not evidence of the reviewed pin.
			// Never enable an unrelated installation on a folder-card click.
			return personalassistanthttp.FolderHomeProviderPreview{}, nil, homeProviderPreviewError("an installed plugin of that name is not the reviewed release")
		}
		return result, declared, nil
	}
	return result, declared, nil
}

type installedHomeProvider int

const (
	installedHomeProviderUnrelated installedHomeProvider = iota
	installedHomeProviderCurrent
	installedHomeProviderOlder
)

// classifyInstalledHomeProvider compares an installed plugin with the newest
// reviewed release of the Home provider it is named after.
func classifyInstalledHomeProvider(entry plugin.InstalledPlugin, release verifiedRelease, provider reviewedintegration.HomeProvider) installedHomeProvider {
	if release.source == "" || release.version == "" || entry.Format != provider.SourceFormat {
		return installedHomeProviderUnrelated
	}
	if entry.Source == release.source && entry.Version == release.version {
		return installedHomeProviderCurrent
	}
	// An older release lives at another exact commit; a record naming this
	// release's commit with another version is inconsistent, not older.
	if order, comparable := reviewedintegration.CompareVersions(release.version, entry.Version); comparable && order > 0 &&
		entry.Source != release.source && provider.ReleaseEntry().IsPinnedSource(entry.Source) {
		return installedHomeProviderOlder
	}
	return installedHomeProviderUnrelated
}

func (s folderHomeProviderSetup) Install(ctx context.Context, key, reviewedVersion string) (personalassistanthttp.FolderHomeProviderPreview, error) {
	preview, err := s.Preview(ctx, key)
	if err != nil || preview.Ready {
		return preview, err
	}
	if preview.Version == "" || preview.Version != reviewedVersion {
		return personalassistanthttp.FolderHomeProviderPreview{}, personalassistant.ErrFolderWorkspaceRefused
	}
	return s.installPreview(ctx, key, preview)
}

// installPreview applies a freshly verified, host-owned preview. A caller that
// binds its own review token can apply the exact confirmed source rather than
// resolving a potentially different release again before downloading it.
func (s folderHomeProviderSetup) installPreview(ctx context.Context, key string, preview personalassistanthttp.FolderHomeProviderPreview) (personalassistanthttp.FolderHomeProviderPreview, error) {
	manager := s.builder.pluginHandler.Manager()
	var sourceFormat plugin.SourceFormat
	for _, entry := range reviewedintegration.HomeProviders() {
		if entry.Key == key {
			sourceFormat = entry.SourceFormat
			break
		}
	}
	reviewed, ok := preview.Disclosure.(plugin.TrustReport)
	if !ok || reviewed.Fingerprint == "" || preview.Source == "" || sourceFormat == "" {
		return personalassistanthttp.FolderHomeProviderPreview{}, personalassistant.ErrFolderWorkspaceRefused
	}
	confirm := func(report plugin.TrustReport) bool {
		return report.Name == preview.PluginID && report.Format == sourceFormat && report.Fingerprint == reviewed.Fingerprint
	}
	if preview.Installed && preview.Update {
		if home := preview.HomeUpgrade; home != nil {
			// The guard would refuse it after the download; refuse it before.
			return personalassistanthttp.FolderHomeProviderPreview{}, &plugin.HomeUpgradeRequiredError{HomeName: home.Name, HomePath: home.Route}
		}
		if _, err := manager.UpdateFromSource(preview.PluginID, preview.Source, sourceFormat, confirm); err != nil {
			if errors.Is(err, plugin.ErrHomeUpgradeRequired) {
				return personalassistanthttp.FolderHomeProviderPreview{}, err
			}
			return personalassistanthttp.FolderHomeProviderPreview{}, personalassistant.ErrFolderOutcomeUnavailable
		}
		if err := manager.SetEnabled(preview.PluginID, true); err != nil {
			return personalassistanthttp.FolderHomeProviderPreview{}, personalassistant.ErrFolderOutcomeUnavailable
		}
		verified, err := s.Preview(ctx, key)
		if err != nil || !verified.Ready {
			return personalassistanthttp.FolderHomeProviderPreview{}, errors.New("reviewed Base provider was not ready after the update")
		}
		return verified, nil
	}
	if preview.Installed {
		if err := manager.SetEnabled(preview.PluginID, true); err != nil {
			return personalassistanthttp.FolderHomeProviderPreview{}, personalassistant.ErrFolderOutcomeUnavailable
		}
		preview.Ready = true
		return preview, nil
	}
	installed, err := manager.Install(preview.Source, sourceFormat, confirm)
	if err != nil || installed.Name != preview.PluginID {
		return personalassistanthttp.FolderHomeProviderPreview{}, personalassistant.ErrFolderOutcomeUnavailable
	}
	if err := manager.SetEnabled(preview.PluginID, true); err != nil {
		return personalassistanthttp.FolderHomeProviderPreview{}, personalassistant.ErrFolderOutcomeUnavailable
	}
	verified, err := s.Preview(ctx, key)
	if err != nil || !verified.Ready {
		return personalassistanthttp.FolderHomeProviderPreview{}, errors.New("reviewed Base provider was not ready after installation")
	}
	return verified, nil
}
