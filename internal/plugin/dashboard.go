package plugin

import (
	"context"
	"errors"
	"fmt"
	"path"
	"strings"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacedashboard"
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
	// Reads names the workspace data groups the page may read
	// (workspacedashboard.DataGroups). Anything else is refused.
	Reads []string `json:"reads,omitempty"`
	// ServiceID and Operations let a plugin that ships a background program
	// call its own operations from the page, under the same rules as its
	// pop-up screens (PRD 13).
	ServiceID  string   `json:"service_id,omitempty"`
	Operations []string `json:"operations,omitempty"`
}

// PublicDashboard is the executable-free projection used by list and preview
// APIs.
type PublicDashboard struct {
	Label string   `json:"label"`
	Reads []string `json:"reads,omitempty"`
}

// Public projects the dashboard without its file path.
func (d ContributedDashboard) Public() PublicDashboard {
	return PublicDashboard{Label: d.Label, Reads: append([]string(nil), d.Reads...)}
}

// maxDashboardOperations bounds the plugin operations one page may call.
const maxDashboardOperations = 64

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
	seenGroups := make(map[string]struct{}, len(dashboard.Reads))
	for _, group := range dashboard.Reads {
		if _, known := workspacedashboard.LookupDataGroup(group); !known {
			return contributionError(CodeComponentUnknown, component, "reads", "dashboard reads an unknown data group", nil)
		}
		if _, duplicate := seenGroups[group]; duplicate {
			return contributionError(CodeComponentDuplicate, component, "reads", "dashboard data group is listed twice", nil)
		}
		seenGroups[group] = struct{}{}
	}
	if dashboard.ServiceID == "" {
		if len(dashboard.Operations) > 0 {
			return contributionError(CodeComponentUnknown, component, "operations", "dashboard operations require a service_id", nil)
		}
		return nil
	}
	var service *ContributedService
	for index := range c.Services {
		if c.Services[index].ID == dashboard.ServiceID {
			service = &c.Services[index]
		}
	}
	if service == nil {
		return contributionError(CodeComponentUnknown, component, "service_id", "dashboard references an unknown service", nil)
	}
	if len(dashboard.Operations) == 0 || len(dashboard.Operations) > maxDashboardOperations {
		return contributionError(CodeContributionInvalid, component, "operations", "a dashboard service needs 1-64 operations", nil)
	}
	declared := make(map[string]struct{}, len(service.Operations))
	for _, operation := range service.Operations {
		declared[operation.ID] = struct{}{}
	}
	seenOperations := make(map[string]struct{}, len(dashboard.Operations))
	for _, operationID := range dashboard.Operations {
		if _, exists := declared[operationID]; !exists {
			return contributionError(CodeComponentUnknown, component, "operations", "dashboard operation is not one of its service's operations", nil)
		}
		// A plugin operation may not wear a data group's name: the broker must
		// never have to guess whether a call reads Ori data or runs the plugin.
		if _, isGroupOperation := workspacedashboard.GroupForOperation(operationID); isGroupOperation {
			return contributionError(CodeComponentDuplicate, component, "operations", "dashboard operation reuses a data group operation id", nil)
		}
		if _, duplicate := seenOperations[operationID]; duplicate {
			return contributionError(CodeComponentDuplicate, component, "operations", "dashboard operation is listed twice", nil)
		}
		seenOperations[operationID] = struct{}{}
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

// ErrDashboardDataUnavailable is a declared data-group read on a host that has
// no dashboard data runtime wired. Production always wires one.
var ErrDashboardDataUnavailable = errors.New("plugin dashboard data is unavailable")

// dashboardRuntime serves a plugin dashboard. A dashboard has no process of
// its own: its status is the plugin's registration, which the broker has
// already checked before calling Status. Calls go to one of two places, by
// operation id alone: a declared data group's read goes to Ori's shared,
// read-only dashboard runtime (the same one user dashboards use), and a
// declared plugin operation goes to the plugin's service. The broker has
// refused every undeclared id before Invoke is reached.
type dashboardRuntime struct {
	data     workspacesurface.Runtime
	groupOps map[string]struct{}
	service  *serviceRuntime
}

func (dashboardRuntime) Status(context.Context, workspacesurface.WorkspaceContext) (workspacesurface.StationStatus, error) {
	return workspacesurface.StationStatus{State: workspacesurface.StationReady, Value: "Ready"}, nil
}

func (r dashboardRuntime) Invoke(ctx context.Context, invocation workspacesurface.Invocation) (workspacesurface.Result, error) {
	if _, read := r.groupOps[invocation.Operation]; read {
		if r.data == nil {
			return workspacesurface.Result{}, ErrDashboardDataUnavailable
		}
		return r.data.Invoke(ctx, invocation)
	}
	if r.service != nil {
		return r.service.Invoke(ctx, invocation)
	}
	return workspacesurface.Result{}, fmt.Errorf("%w: %q", ErrDashboardOperationUnknown, invocation.Operation)
}

// dashboardService is the plugin service a dashboard may call, resolved by the
// lifecycle from the installed record.
type dashboardService struct {
	runtime    *serviceRuntime
	operations map[string]ContributedOperation
}

// dashboardRegistration returns the inert capability and trusted binding for
// an installed plugin's dashboard. The binding is omitted when the plugin's
// registration is unavailable, exactly as for its capability surfaces.
//
// The surface's operations are the declared groups' reads followed by the
// declared plugin operations. Both the install prompt and this list are read
// from the same `dashboard` declaration.
func dashboardRegistration(installed InstalledPlugin, includeBinding bool, data workspacesurface.Runtime, service *dashboardService) (workspacesurface.Capability, *workspacesurface.Binding) {
	dashboard := installed.WorkspaceSurfaces.Dashboard
	groupOperationIDs, groupOperations := workspacedashboard.OperationsForGroups(dashboard.Reads)
	operationIDs := append(append([]string(nil), groupOperationIDs...), dashboard.Operations...)
	operations := make(map[string]workspacesurface.Operation, len(operationIDs))
	groupOps := make(map[string]struct{}, len(groupOperations))
	for id, operation := range groupOperations {
		operations[id] = operation
		groupOps[id] = struct{}{}
	}
	confirmation := false
	if service != nil {
		for _, id := range dashboard.Operations {
			operation := service.operations[id]
			operations[id] = runtimeOperation(operation)
			confirmation = confirmation || operation.Policy == string(workspacesurface.PolicyConfirmationRequired)
		}
	}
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
		Polling:      workspacesurface.Polling{MapSeconds: 60, OpenSeconds: 60},
		OperationIDs: operationIDs,
		// Ori's confirmation step applies to the page's plugin operations
		// exactly as it does to a pop-up screen's (PRD 13).
		ConfirmationEnabled: confirmation,
	}
	capability := workspacesurface.Capability{
		ID: DashboardCapabilityID, Version: 1,
		Display:  workspacesurface.Display{Name: dashboard.Label, Description: description},
		Surfaces: []workspacesurface.Surface{surface},
	}
	if !includeBinding {
		return capability, nil
	}
	runtime := dashboardRuntime{data: data, groupOps: groupOps}
	if service != nil {
		runtime.service = service.runtime
	}
	binding := workspacesurface.Binding{
		CapabilityID: DashboardCapabilityID, SurfaceID: DashboardSurfaceID,
		AssetRoot: installed.InstallDir, AssetVersion: installed.ComponentFingerprint,
		EntryAsset: dashboard.EntryAsset,
		Operations: operations,
		Runtime:    runtime,
	}
	return capability, &binding
}
