package plugin

import (
	"context"
	"errors"
	"fmt"
	"path"
	"strings"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// A plugin dashboard is registered under its plugin owner with this fixed
// capability and surface, so its qualified key is
// "plugin:<plugin>:dashboard:main". A manifest may not also declare a
// capability with this id, which keeps the key from colliding.
const (
	DashboardCapabilityID = "dashboard"
	DashboardSurfaceID    = "main"

	// maxDashboardLabelRunes keeps the tab label short enough to sit in the
	// workspace view switcher. Longer labels are a manifest error, not a
	// truncation, so the author sees exactly what the user will.
	maxDashboardLabelRunes = 40

	// The host icon token the dashboard tab and catalog use.
	dashboardIconToken = "grid"
)

// ContributedDashboard is a plugin's own page, shown as an extra workspace tab
// in the same sandboxed frame a user dashboard uses. It is inert manifest
// data: the entry file is resolved against the trusted install directory by the
// lifecycle, never by the browser.
type ContributedDashboard struct {
	// Label is the tab's visible name.
	Label string `json:"label"`
	// EntryAsset is the dashboard's HTML file, relative to the plugin folder.
	EntryAsset string `json:"entry_asset"`
}

// PublicDashboard is the executable-free projection used by list and preview
// APIs.
type PublicDashboard struct {
	Label string `json:"label"`
}

// Public projects the dashboard without its file path.
func (d ContributedDashboard) Public() PublicDashboard {
	return PublicDashboard{Label: d.Label}
}

func validateDashboard(c *SurfaceContribution) error {
	if c == nil || c.Dashboard == nil {
		return nil
	}
	const component = "dashboard"
	dashboard := c.Dashboard
	if invalidText(dashboard.Label, 120, false) || utf8.RuneCountInString(dashboard.Label) > maxDashboardLabelRunes {
		return contributionError(CodeContributionInvalid, component, "label", "dashboard label must be 1-40 characters of plain text", nil)
	}
	if !safeContributionPath(dashboard.EntryAsset) || path.Ext(dashboard.EntryAsset) != ".html" {
		return contributionError(CodeAssetPathInvalid, component, "entry_asset", "entry asset must be a safe relative HTML path", nil)
	}
	for _, capability := range c.Capabilities {
		if capability.ID == DashboardCapabilityID {
			return contributionError(CodeComponentDuplicate, component, "capabilities", "a manifest with a dashboard cannot also declare a capability named dashboard", nil)
		}
	}
	return nil
}

// DashboardKey is the qualified surface key a plugin's dashboard registers
// under.
func DashboardKey(pluginID string) string {
	owner := workspacesurface.Owner{Kind: workspacesurface.OwnerPlugin, ID: strings.ToLower(strings.TrimSpace(pluginID))}
	return workspacesurface.SurfaceKey(owner, DashboardCapabilityID, DashboardSurfaceID)
}

// IsDashboardSurface reports whether a registered surface is a plugin
// dashboard. Capability surfaces cannot use the workspace_view placement, so a
// plugin-owned workspace_view surface can only come from a dashboard
// declaration.
func IsDashboardSurface(surface workspacesurface.RegisteredSurface) bool {
	return surface.Owner.Kind == workspacesurface.OwnerPlugin &&
		surface.Surface.Placement == workspacesurface.PlacementWorkspaceView &&
		surface.Capability.ID == DashboardCapabilityID && surface.Surface.ID == DashboardSurfaceID
}

// DashboardAttachedTo is the attachment rule for a plugin dashboard (PRD 6).
// It answers only "does this workspace carry this plugin"; whether the plugin
// is installed, enabled and at the registered generation is the caller's
// separate check.
//
// A workspace carries the plugin when it is a Home whose provider is that
// plugin, or when one of that plugin's capabilities is installed on it. Both
// facts are provenance recorded by Ori when the Home was created or the
// capability was attached; neither is inferred from a name. Nothing about the
// dashboard itself is persisted, so the answer follows the workspace as it is
// now.
func DashboardAttachedTo(ws *workspace.Workspace, pluginID string) bool {
	pluginID = workspace.NormalizeCapabilityID(pluginID)
	if ws == nil || pluginID == "" {
		return false
	}
	if homeProviderPlugin(ws) == pluginID {
		return true
	}
	for _, record := range ws.GetInstalledCapabilities() {
		if record.Owner != nil && record.Owner.MatchesPlugin(pluginID) {
			return true
		}
	}
	return false
}

// homeProviderPlugin is the plugin that declared this workspace's Home, or ""
// when it is not a Home. A project linked to a Home is not itself a Home.
func homeProviderPlugin(ws *workspace.Workspace) string {
	if ws.GetAssistantProjectLink() != nil {
		return ""
	}
	state := ws.GetAssistantProgramState()
	if state == nil {
		return ""
	}
	if state.HomeProvider != nil {
		return workspace.NormalizeCapabilityID(state.HomeProvider.PluginID)
	}
	return workspace.NormalizeCapabilityID(state.Key.PluginID)
}

// ErrDashboardOperationUnknown is returned for an operation the dashboard did
// not declare. The broker refuses undeclared ids before any runtime is called;
// this is the runtime's own refusal behind it.
var ErrDashboardOperationUnknown = errors.New("plugin dashboard operation is not available")

// dashboardRuntime serves a plugin dashboard. A dashboard has no process of
// its own: its status is the plugin's registration, which the broker has
// already checked before calling Status.
type dashboardRuntime struct{}

func (dashboardRuntime) Status(context.Context, workspacesurface.WorkspaceContext) (workspacesurface.StationStatus, error) {
	return workspacesurface.StationStatus{State: workspacesurface.StationReady, Value: "Ready"}, nil
}

func (dashboardRuntime) Invoke(_ context.Context, invocation workspacesurface.Invocation) (workspacesurface.Result, error) {
	return workspacesurface.Result{}, fmt.Errorf("%w: %q", ErrDashboardOperationUnknown, invocation.Operation)
}

// dashboardRegistration returns the inert capability and trusted binding for
// an installed plugin's dashboard. The binding is omitted when the plugin's
// registration is unavailable, exactly as for its capability surfaces.
func dashboardRegistration(installed InstalledPlugin, includeBinding bool) (workspacesurface.Capability, *workspacesurface.Binding) {
	dashboard := installed.WorkspaceSurfaces.Dashboard
	description := "A page added by the " + strings.TrimSpace(installed.Name) + " plugin."
	if len(description) > 500 {
		description = "A page added by a plugin."
	}
	surface := workspacesurface.Surface{
		ID: DashboardSurfaceID, Label: dashboard.Label, Description: description,
		Icon:      workspacesurface.Icon{Kind: "host", Value: dashboardIconToken},
		Placement: workspacesurface.PlacementWorkspaceView,
		Modal:     workspacesurface.Modal{Width: 1200, Height: 800},
		// The host polls status while the tab is open. A dashboard's status is
		// its registration, so the slowest permitted cadence is enough.
		Polling: workspacesurface.Polling{MapSeconds: 60, OpenSeconds: 60},
	}
	capability := workspacesurface.Capability{
		ID: DashboardCapabilityID, Version: 1,
		Display:  workspacesurface.Display{Name: dashboard.Label, Description: description},
		Surfaces: []workspacesurface.Surface{surface},
	}
	if !includeBinding {
		return capability, nil
	}
	binding := workspacesurface.Binding{
		CapabilityID: DashboardCapabilityID, SurfaceID: DashboardSurfaceID,
		AssetRoot: installed.InstallDir, AssetVersion: installed.ComponentFingerprint,
		EntryAsset: dashboard.EntryAsset,
		Operations: map[string]workspacesurface.Operation{},
		Runtime:    dashboardRuntime{},
	}
	return capability, &binding
}
