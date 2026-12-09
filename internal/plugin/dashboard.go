package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/outsidefetch"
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
// in the same sandboxed frame a user dashboard uses; a declared file tree
// (FileTree), which Ori draws as columns on its Files tab; or both. It is inert
// manifest data: a page's entry file is resolved against the trusted install
// directory by the lifecycle, never by the browser.
type ContributedDashboard struct {
	// Label is the tab's visible name. A file tree alone has none.
	Label string `json:"label,omitempty"`
	// EntryAsset is the dashboard's HTML file, relative to the plugin folder.
	// A file tree alone has none.
	EntryAsset string `json:"entry_asset,omitempty"`
	// FileTree declares a file tree. It requires plugin_dashboard_tree_v1.
	// Alone it takes none of the page's fields; beside a whole page it also
	// requires plugin_dashboard_page_and_tree_v1.
	FileTree *DashboardFileTree `json:"file_tree,omitempty"`
	// Reads names the workspace data groups the page may read
	// (workspacedashboard.DataGroups). Anything else is refused.
	Reads []string `json:"reads,omitempty"`
	// Screens names the screens of Ori's own the page may ask Ori to show
	// (workspacedashboard.Screens), such as Ori's screen for one project. The
	// page changes nothing through one. Declaring any requires
	// plugin_dashboard_screens_v1.
	Screens []string `json:"screens,omitempty"`
	// ServiceID and Operations let a plugin that ships a background program
	// call its own operations from the page, under the same rules as its
	// pop-up screens (PRD 13).
	ServiceID  string   `json:"service_id,omitempty"`
	Operations []string `json:"operations,omitempty"`
	// Hosts are the outside services the page may ask Ori to fetch from
	// (PRD 18). Each is an exact host name with the reason the user is shown.
	// Declaring any requires plugin_dashboard_hosts_v1.
	Hosts []DashboardHost `json:"hosts,omitempty"`
	// Keys are the keys the user gives Ori for the page's outside requests
	// (PRD 30). Each is sent only to one declared host, in one header. The
	// page names a key; it never sees one. Declaring any requires
	// plugin_dashboard_keys_v1.
	Keys []DashboardKeySpec `json:"keys,omitempty"`
}

// DashboardHost is one outside service a dashboard may reach through Ori.
type DashboardHost struct {
	Host   string `json:"host"`
	Reason string `json:"reason"`
}

// DashboardKeySpec is one key a dashboard's outside requests may carry. Label is
// what the user is shown; Host is one of the dashboard's declared hosts;
// Header and the optional Prefix say how Ori sends it.
type DashboardKeySpec struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	Host   string `json:"host"`
	Header string `json:"header"`
	Prefix string `json:"prefix,omitempty"`
}

// PublicDashboard is the executable-free projection used by list and preview
// APIs.
type PublicDashboard struct {
	Label    string             `json:"label,omitempty"`
	Reads    []string           `json:"reads,omitempty"`
	Screens  []string           `json:"screens,omitempty"`
	Hosts    []DashboardHost    `json:"hosts,omitempty"`
	Keys     []DashboardKeySpec `json:"keys,omitempty"`
	FileTree *DashboardFileTree `json:"file_tree,omitempty"`
}

// Public projects the dashboard without its file path.
func (d ContributedDashboard) Public() PublicDashboard {
	return PublicDashboard{
		Label: d.Label, Reads: append([]string(nil), d.Reads...),
		Screens:  append([]string(nil), d.Screens...),
		Hosts:    append([]DashboardHost(nil), d.Hosts...),
		Keys:     append([]DashboardKeySpec(nil), d.Keys...),
		FileTree: d.FileTree.Clone(),
	}
}

// ReadsHomeLabels reports a dashboard whose page reads the Home's tags and
// groups (home.labels), the one data group with a host feature of its own.
func (d *ContributedDashboard) ReadsHomeLabels() bool {
	return d != nil && slices.Contains(d.Reads, workspacedashboard.GroupHomeLabels)
}

// AsksForScreens reports a dashboard whose page may ask Ori to show a screen
// of Ori's own, which has a host feature of its own.
func (d *ContributedDashboard) AsksForScreens() bool {
	return d != nil && len(d.Screens) > 0
}

// AsksForProjectList reports a dashboard whose page may ask Ori to show Ori's
// own list of a Home's projects (home.project_list), the one screen with a
// host feature of its own: on a Home the plugin declared, the page's tab takes
// the place of Ori's own button for that list.
func (d *ContributedDashboard) AsksForProjectList() bool {
	return d != nil && slices.Contains(d.Screens, workspacedashboard.ScreenHomeProjectList)
}

// UsesHomeFill reports a dashboard whose page reads how the filling in of a
// Base's projects stands (the home.fill group) or may ask for Ori's own
// question about it (the home.fill screen). One host feature covers both.
func (d *ContributedDashboard) UsesHomeFill() bool {
	return d != nil && (slices.Contains(d.Reads, workspacedashboard.GroupHomeFill) ||
		slices.Contains(d.Screens, workspacedashboard.ScreenHomeFill))
}

// OutsideKeys returns the declared keys as the outside-request service takes
// them.
func (d ContributedDashboard) OutsideKeys() []outsidefetch.Key {
	keys := make([]outsidefetch.Key, 0, len(d.Keys))
	for _, key := range d.Keys {
		keys = append(keys, outsidefetch.Key{ID: key.ID, Host: key.Host, Header: key.Header, Prefix: key.Prefix})
	}
	return keys
}

// HostNames returns the declared host names, in manifest order.
func (d ContributedDashboard) HostNames() []string {
	names := make([]string, 0, len(d.Hosts))
	for _, host := range d.Hosts {
		names = append(names, host.Host)
	}
	return names
}

// maxDashboardOperations bounds the plugin operations one page may call.
const maxDashboardOperations = 64

func validateDashboard(c *SurfaceContribution) error {
	if c == nil || c.Dashboard == nil {
		return nil
	}
	const component = "dashboard"
	dashboard := c.Dashboard
	for _, capability := range c.Capabilities {
		if capability.ID == DashboardCapabilityID {
			return contributionError(CodeComponentDuplicate, component, "capabilities", "a manifest with a dashboard cannot also declare a capability named dashboard", nil)
		}
	}
	if dashboard.HasFileTree() {
		if err := validateDashboardFileTree(c); err != nil {
			return err
		}
		if !dashboard.HasPage() {
			return nil
		}
	}
	if invalidText(dashboard.Label, 120, false) || utf8.RuneCountInString(dashboard.Label) > maxDashboardLabelRunes {
		return contributionError(CodeContributionInvalid, component, "label", "dashboard label must be 1-40 characters of plain text", nil)
	}
	if !safeContributionPath(dashboard.EntryAsset) || path.Ext(dashboard.EntryAsset) != ".html" {
		return contributionError(CodeAssetPathInvalid, component, "entry_asset", "entry asset must be a safe relative HTML path", nil)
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
	seenScreens := make(map[string]struct{}, len(dashboard.Screens))
	for _, screen := range dashboard.Screens {
		if _, known := workspacedashboard.LookupScreen(screen); !known {
			return contributionError(CodeComponentUnknown, component, "screens", "dashboard asks for an unknown screen", nil)
		}
		if _, duplicate := seenScreens[screen]; duplicate {
			return contributionError(CodeComponentDuplicate, component, "screens", "dashboard screen is listed twice", nil)
		}
		seenScreens[screen] = struct{}{}
	}
	if err := validateDashboardHosts(dashboard.Hosts); err != nil {
		return err
	}
	if err := validateDashboardKeys(dashboard.Keys, dashboard.Hosts); err != nil {
		return err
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
		// Nor a screen's: a plugin operation named like one would make the
		// browser host open Ori's screen on the plugin's own say-so.
		if _, isScreenOperation := workspacedashboard.ScreenForOperation(operationID); isScreenOperation {
			return contributionError(CodeComponentDuplicate, component, "operations", "dashboard operation reuses a screen operation id", nil)
		}
		if operationID == outsidefetch.OperationID {
			return contributionError(CodeComponentDuplicate, component, "operations", "dashboard operation reuses Ori's outside.fetch id", nil)
		}
		if _, duplicate := seenOperations[operationID]; duplicate {
			return contributionError(CodeComponentDuplicate, component, "operations", "dashboard operation is listed twice", nil)
		}
		seenOperations[operationID] = struct{}{}
	}
	return nil
}

// validateDashboardHosts checks the outside services a dashboard declares:
// at most 8, each an exact public host name listed once, each with a reason of
// 1-80 characters of plain text (PRD 18).
func validateDashboardHosts(hosts []DashboardHost) error {
	const component = "dashboard"
	if len(hosts) > outsidefetch.MaxHosts {
		return contributionError(CodeContributionInvalid, component, "hosts", "a dashboard may declare at most 8 outside hosts", nil)
	}
	seen := make(map[string]struct{}, len(hosts))
	for _, host := range hosts {
		if !outsidefetch.ValidHost(host.Host) {
			return contributionError(CodeContributionInvalid, component, "hosts", "an outside host must be an exact, lowercase public host name with no scheme, port or wildcard", nil)
		}
		if _, duplicate := seen[host.Host]; duplicate {
			return contributionError(CodeComponentDuplicate, component, "hosts", "an outside host is listed twice", nil)
		}
		seen[host.Host] = struct{}{}
		if invalidText(host.Reason, 4*outsidefetch.MaxReasonRunes, false) || utf8.RuneCountInString(host.Reason) > outsidefetch.MaxReasonRunes {
			return contributionError(CodeContributionInvalid, component, "hosts", "an outside host needs a reason of 1-80 characters of plain text", nil)
		}
	}
	return nil
}

// validateDashboardKeys checks the keys a dashboard declares (PRD 30): at most
// 4, each with an id listed once, a label of 1-60 characters of plain text,
// one of the dashboard's declared hosts, and a header that does not change
// where or how the request goes. A prefix, when given, is short plain ASCII.
func validateDashboardKeys(keys []DashboardKeySpec, hosts []DashboardHost) error {
	const component = "dashboard"
	if len(keys) > outsidefetch.MaxKeys {
		return contributionError(CodeContributionInvalid, component, "keys", "a dashboard may declare at most 4 keys", nil)
	}
	declaredHosts := make(map[string]struct{}, len(hosts))
	for _, host := range hosts {
		declaredHosts[host.Host] = struct{}{}
	}
	seen := make(map[string]struct{}, len(keys))
	for _, key := range keys {
		if !outsidefetch.ValidKeyID(key.ID) {
			return contributionError(CodeContributionInvalid, component, "keys", "a key id must be a lowercase letter then up to 31 lowercase letters, digits, - or _", nil)
		}
		if _, duplicate := seen[key.ID]; duplicate {
			return contributionError(CodeComponentDuplicate, component, "keys", "a key id is listed twice", nil)
		}
		seen[key.ID] = struct{}{}
		if invalidText(key.Label, 4*outsidefetch.MaxKeyLabelRunes, false) || utf8.RuneCountInString(key.Label) > outsidefetch.MaxKeyLabelRunes {
			return contributionError(CodeContributionInvalid, component, "keys", "a key needs a label of 1-60 characters of plain text", nil)
		}
		if _, declared := declaredHosts[key.Host]; !declared {
			return contributionError(CodeComponentUnknown, component, "keys", "a key must name one of the dashboard's declared hosts", nil)
		}
		if !outsidefetch.ValidKeyHeader(key.Header) {
			return contributionError(CodeContributionInvalid, component, "keys", "a key header must be a plain header name that does not change where or how the request goes", nil)
		}
		if !outsidefetch.ValidKeyPrefix(key.Prefix) {
			return contributionError(CodeContributionInvalid, component, "keys", "a key prefix must be at most 32 printable ASCII characters", nil)
		}
	}
	return nil
}

// DashboardOwnerID is the plugin id a dashboard's outside requests and keys
// are kept under: the installed plugin's name, normalized as capability ids
// are. The registration and the key endpoints use it alike.
func DashboardOwnerID(name string) string {
	return workspace.NormalizeCapabilityID(name)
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
	if ws.HomeProviderPluginID() == pluginID {
		return true
	}
	for _, record := range ws.GetInstalledCapabilities() {
		if record.Owner != nil && record.Owner.MatchesPlugin(pluginID) {
			return true
		}
	}
	return false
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
//
// outside.fetch, present only when the dashboard declared hosts, goes to Ori's
// one outside-request service with the plugin's identity and approved hosts
// from this registration, never from the page.
type dashboardRuntime struct {
	data     workspacesurface.Runtime
	groupOps map[string]struct{}
	service  *serviceRuntime
	outside  *dashboardOutside
}

// OutsideFetcher is Ori's one outside-request service (internal/outsidefetch).
// Its errors are OperationRefusals with the fixed outside codes.
type OutsideFetcher interface {
	Fetch(context.Context, outsidefetch.Request) (outsidefetch.Response, error)
}

// dashboardOutside binds a fetcher to one installed release's approved hosts
// and keys.
type dashboardOutside struct {
	fetcher  OutsideFetcher
	pluginID string
	version  string
	hosts    []string
	keys     []outsidefetch.Key
}

func (o *dashboardOutside) invoke(ctx context.Context, invocation workspacesurface.Invocation) (workspacesurface.Result, error) {
	// The broker has already applied the closed input schema. The page names
	// at most a key; which host, header and prefix it is sent with comes from
	// this registration.
	var input struct {
		URL          string `json:"url"`
		ReuseSeconds int    `json:"reuse_seconds"`
		Key          string `json:"key"`
	}
	if err := json.Unmarshal(invocation.Input, &input); err != nil {
		return workspacesurface.Result{}, &workspacesurface.OperationRefusal{Code: outsidefetch.CodeHostNotDeclared, Message: "The request did not name an address."}
	}
	if o.fetcher == nil {
		return workspacesurface.Result{}, &workspacesurface.OperationRefusal{Code: outsidefetch.CodeNetworkError, Message: "Ori cannot make outside requests right now."}
	}
	response, err := o.fetcher.Fetch(ctx, outsidefetch.Request{
		PluginID: o.pluginID, Version: o.version, WorkspaceID: invocation.Workspace.WorkspaceID,
		Hosts: o.hosts, URL: input.URL, ReuseSeconds: input.ReuseSeconds,
		Keys: o.keys, KeyID: input.Key,
	})
	if err != nil {
		var refusal *workspacesurface.OperationRefusal
		if errors.As(err, &refusal) {
			return workspacesurface.Result{}, refusal
		}
		return workspacesurface.Result{}, &workspacesurface.OperationRefusal{Code: outsidefetch.CodeNetworkError, Message: "Ori could not reach that host."}
	}
	output, err := outsidefetch.Encode(response)
	if err != nil || len(output) > outsidefetch.MaxOutputBytes {
		return workspacesurface.Result{}, &workspacesurface.OperationRefusal{Code: outsidefetch.CodeTooLarge, Message: "The response is too large to pass to the page."}
	}
	return workspacesurface.Result{Output: output}, nil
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
	if invocation.Operation == outsidefetch.OperationID && r.outside != nil {
		return r.outside.invoke(ctx, invocation)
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

// dashboardPluginOperations returns the plugin's own operations a dashboard
// page may call. One named like a screen's ask is left out. Validation refuses
// that name at install, but a record installed before screens existed was
// never checked for it, and the page host opens Ori's screen on that id: it
// must be answered by Ori's own lookup or by nothing, never by a plugin.
func dashboardPluginOperations(dashboard *ContributedDashboard) []string {
	kept := make([]string, 0, len(dashboard.Operations))
	for _, id := range dashboard.Operations {
		if _, reserved := workspacedashboard.ScreenForOperation(id); reserved {
			continue
		}
		kept = append(kept, id)
	}
	return kept
}

// dashboardRegistration returns the inert capability and trusted binding for
// an installed plugin's dashboard. The binding is omitted when the plugin's
// registration is unavailable, exactly as for its capability surfaces.
//
// The surface's operations are the declared groups' reads, then the declared
// screens' asks, then outside.fetch when the dashboard declared hosts, then
// the declared plugin operations. The install prompt and this list are read
// from the same `dashboard` declaration.
func dashboardRegistration(installed InstalledPlugin, includeBinding bool, data workspacesurface.Runtime, outside OutsideFetcher, service *dashboardService) (workspacesurface.Capability, *workspacesurface.Binding) {
	dashboard := installed.WorkspaceSurfaces.Dashboard
	groupOperationIDs, groupOperations := workspacedashboard.OperationsForGroups(dashboard.Reads)
	// A screen's ask is served by the same shared, read-only runtime as the
	// reads: on the server it only looks one project up.
	screenOperationIDs, screenOperations := workspacedashboard.OperationsForScreens(dashboard.Screens)
	for id, operation := range screenOperations {
		groupOperations[id] = operation
	}
	operationIDs := append(append([]string(nil), groupOperationIDs...), screenOperationIDs...)
	if len(dashboard.Hosts) > 0 {
		operationIDs = append(operationIDs, outsidefetch.OperationID)
	}
	pluginOperationIDs := dashboardPluginOperations(dashboard)
	operationIDs = append(operationIDs, pluginOperationIDs...)
	operations := make(map[string]workspacesurface.Operation, len(operationIDs))
	groupOps := make(map[string]struct{}, len(groupOperations))
	for id, operation := range groupOperations {
		operations[id] = operation
		groupOps[id] = struct{}{}
	}
	if len(dashboard.Hosts) > 0 {
		operations[outsidefetch.OperationID] = outsidefetch.Operation()
	}
	confirmation := false
	if service != nil {
		for _, id := range pluginOperationIDs {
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
	if len(dashboard.Hosts) > 0 {
		runtime.outside = &dashboardOutside{
			fetcher: outside, pluginID: DashboardOwnerID(installed.Name), version: installed.ComponentFingerprint,
			hosts: dashboard.HostNames(), keys: dashboard.OutsideKeys(),
		}
	}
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
