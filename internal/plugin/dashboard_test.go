package plugin

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacedashboard"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// dashboardOnlyManifest is a plugin that ships nothing but a dashboard: no
// service, no capability, no blueprint (PRD 2).
func dashboardOnlyManifest(mutate func(map[string]any)) []byte {
	document := map[string]any{
		"schema_version":         1,
		"name":                   "dashboard-demo",
		"version":                "0.1.0",
		"protocol":               map[string]any{"min": 1, "max": 1},
		"requires_host_features": []string{HostFeaturePluginDashboardV1},
		"dashboard": map[string]any{
			"label":       "Releases",
			"entry_asset": "dashboard/index.html",
		},
	}
	if mutate != nil {
		mutate(document)
	}
	data, _ := json.Marshal(document)
	return data
}

func TestDashboardOnlyPluginParsesWithoutAService(t *testing.T) {
	contribution, err := ParseSurfaceContribution(dashboardOnlyManifest(nil))
	if err != nil {
		t.Fatalf("dashboard-only manifest rejected: %v", err)
	}
	if contribution.Dashboard == nil || contribution.Dashboard.Label != "Releases" || len(contribution.Services) != 0 {
		t.Fatalf("dashboard = %+v services = %d", contribution.Dashboard, len(contribution.Services))
	}
	public, err := json.Marshal(contribution.Public())
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(public), `"dashboard":{"label":"Releases"}`) || strings.Contains(string(public), "entry_asset") {
		t.Fatalf("public projection = %s", public)
	}
}

// PRD 3: an Ori without the feature refuses the dashboard the same way it
// refuses any unsupported host feature.
func TestDashboardRequiresItsHostFeature(t *testing.T) {
	missing := dashboardOnlyManifest(func(document map[string]any) { delete(document, "requires_host_features") })
	if _, err := ParseSurfaceContribution(missing); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("dashboard without plugin_dashboard_v1 error = %v", err)
	}

	contribution, err := ParseSurfaceContribution(dashboardOnlyManifest(nil))
	if err != nil {
		t.Fatal(err)
	}
	older := slices.DeleteFunc(HostFeatures(), func(feature string) bool { return feature == HostFeaturePluginDashboardV1 })
	if err := contribution.ValidateForHost(SurfaceProtocolVersion, older); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("an older host accepted a dashboard: %v", err)
	}
}

func TestDashboardDeclarationIsValidatedStrictly(t *testing.T) {
	cases := map[string]struct {
		mutate func(map[string]any)
		code   ContributionErrorCode
	}{
		"empty label": {func(d map[string]any) {
			d["dashboard"].(map[string]any)["label"] = ""
		}, CodeContributionInvalid},
		"label too long": {func(d map[string]any) {
			d["dashboard"].(map[string]any)["label"] = strings.Repeat("é", 41)
		}, CodeContributionInvalid},
		"label with a control character": {func(d map[string]any) {
			d["dashboard"].(map[string]any)["label"] = "Rel\neases"
		}, CodeContributionInvalid},
		"entry outside the plugin": {func(d map[string]any) {
			d["dashboard"].(map[string]any)["entry_asset"] = "../index.html"
		}, CodeAssetPathInvalid},
		"entry not HTML": {func(d map[string]any) {
			d["dashboard"].(map[string]any)["entry_asset"] = "dashboard/app.js"
		}, CodeAssetPathInvalid},
		"unknown field": {func(d map[string]any) {
			d["dashboard"].(map[string]any)["placement"] = "map_modal"
		}, CodeContributionInvalid},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := ParseSurfaceContribution(dashboardOnlyManifest(tc.mutate)); !ContributionErrorIs(err, tc.code) {
				t.Fatalf("error = %v, want %s", err, tc.code)
			}
		})
	}
	label40 := dashboardOnlyManifest(func(d map[string]any) {
		d["dashboard"].(map[string]any)["label"] = strings.Repeat("é", 40)
	})
	if _, err := ParseSurfaceContribution(label40); err != nil {
		t.Fatalf("a 40-character label was refused: %v", err)
	}
}

// The dashboard registers as capability "dashboard"; a manifest that also
// declares a capability with that id would collide with it.
func TestDashboardRefusesACapabilityThatWouldShareItsKey(t *testing.T) {
	var document map[string]any
	if err := json.Unmarshal(canonicalSurfaceFixture(t), &document); err != nil {
		t.Fatal(err)
	}
	document["requires_host_features"] = []string{HostFeaturePluginDashboardV1}
	document["dashboard"] = map[string]any{"label": "Releases", "entry_asset": "ui/dashboard.html"}
	data, _ := json.Marshal(document)
	if _, err := ParseSurfaceContribution(data); err != nil {
		t.Fatalf("a dashboard beside an ordinary capability was refused: %v", err)
	}
	document["capabilities"].([]any)[0].(map[string]any)["id"] = DashboardCapabilityID
	data, _ = json.Marshal(document)
	if _, err := ParseSurfaceContribution(data); !ContributionErrorIs(err, CodeComponentDuplicate) {
		t.Fatalf("capability named dashboard error = %v", err)
	}
}

// A capability's own surfaces still cannot ask for the full-page placement;
// the dashboard declaration is the only way in.
func TestCapabilitySurfacesStillCannotUseTheWorkspaceView(t *testing.T) {
	var document map[string]any
	if err := json.Unmarshal(canonicalSurfaceFixture(t), &document); err != nil {
		t.Fatal(err)
	}
	surface := document["capabilities"].([]any)[0].(map[string]any)["surfaces"].([]any)[0].(map[string]any)
	surface["placement"] = workspacesurface.PlacementWorkspaceView
	data, _ := json.Marshal(document)
	if _, err := ParseSurfaceContribution(data); !ContributionErrorIs(err, CodePlacementUnsupported) {
		t.Fatalf("capability surface workspace_view error = %v", err)
	}
}

// The schema an author validates against and the host's own list must name
// the same features, and the schema must describe the dashboard.
func TestSchemaDescribesTheDashboardAndEveryHostFeature(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("schema", "workspace-surface-v1.schema.json"))
	if err != nil {
		t.Fatal(err)
	}
	var schema struct {
		Properties struct {
			RequiresHostFeatures struct {
				MaxItems int `json:"maxItems"`
				Items    struct {
					Enum []string `json:"enum"`
				} `json:"items"`
			} `json:"requires_host_features"`
			Dashboard map[string]any `json:"dashboard"`
		} `json:"properties"`
		Defs map[string]struct {
			AdditionalProperties *bool          `json:"additionalProperties"`
			Required             []string       `json:"required"`
			Properties           map[string]any `json:"properties"`
		} `json:"$defs"`
	}
	if err := json.Unmarshal(data, &schema); err != nil {
		t.Fatal(err)
	}
	if got, want := schema.Properties.RequiresHostFeatures.Items.Enum, HostFeatures(); !slices.Equal(got, want) {
		t.Fatalf("schema host features = %v, host = %v", got, want)
	}
	if got := schema.Properties.RequiresHostFeatures.MaxItems; got != maxRequiredHostFeatures {
		t.Fatalf("schema allows %d required features, host %d", got, maxRequiredHostFeatures)
	}
	if schema.Properties.Dashboard == nil {
		t.Fatal("schema has no top-level dashboard property")
	}
	def, ok := schema.Defs["dashboard"]
	if !ok || def.AdditionalProperties == nil || *def.AdditionalProperties {
		t.Fatalf("dashboard definition is missing or open: %+v", def)
	}
	for _, field := range []string{"label", "entry_asset"} {
		if _, ok := def.Properties[field]; !ok || !slices.Contains(def.Required, field) {
			t.Fatalf("dashboard definition does not require %q: %+v", field, def)
		}
	}
	// The schema's data groups are the host's data groups, in the same order.
	reads, _ := json.Marshal(def.Properties["reads"])
	var readsSchema struct {
		Items struct {
			Enum []string `json:"enum"`
		} `json:"items"`
	}
	if err := json.Unmarshal(reads, &readsSchema); err != nil {
		t.Fatal(err)
	}
	var groups []string
	for _, group := range workspacedashboard.DataGroups() {
		groups = append(groups, group.ID)
	}
	if !slices.Equal(readsSchema.Items.Enum, groups) {
		t.Fatalf("schema data groups = %v, host = %v", readsSchema.Items.Enum, groups)
	}
	for _, field := range []string{"service_id", "operations"} {
		if _, ok := def.Properties[field]; !ok {
			t.Fatalf("dashboard definition has no %q", field)
		}
	}
	// A dashboard is a page, which may carry a file tree beside it, or a file
	// tree alone. Both shapes use the one tree definition.
	refs, _ := json.Marshal(schema.Properties.Dashboard["oneOf"])
	if string(refs) != `[{"$ref":"#/$defs/dashboard"},{"$ref":"#/$defs/dashboardFileTree"}]` {
		t.Fatalf("schema dashboard = %s", refs)
	}
	tree, ok := schema.Defs["dashboardFileTree"]
	if !ok || tree.AdditionalProperties == nil || *tree.AdditionalProperties || !slices.Equal(tree.Required, []string{"file_tree"}) {
		t.Fatalf("file tree definition is missing or open: %+v", tree)
	}
	shared, ok := schema.Defs["fileTree"]
	if !ok || shared.AdditionalProperties == nil || *shared.AdditionalProperties || !slices.Equal(shared.Required, []string{"columns"}) {
		t.Fatalf("shared tree definition is missing or open: %+v", shared)
	}
	for name, properties := range map[string]map[string]any{"a page": def.Properties, "a tree alone": tree.Properties} {
		reference, _ := json.Marshal(properties["file_tree"])
		if !strings.Contains(string(reference), `"$ref":"#/$defs/fileTree"`) || slices.Contains(def.Required, "file_tree") {
			t.Fatalf("%s: file_tree = %s", name, reference)
		}
	}
}

func TestDashboardReadsAndOperationsAreValidated(t *testing.T) {
	withReads := func(reads ...string) func(map[string]any) {
		return func(d map[string]any) { d["dashboard"].(map[string]any)["reads"] = reads }
	}
	if _, err := ParseSurfaceContribution(dashboardOnlyManifest(withReads("home.projects", "workspace.tickets"))); err != nil {
		t.Fatalf("declared data groups refused: %v", err)
	}
	for name, tc := range map[string]struct {
		mutate func(map[string]any)
		code   ContributionErrorCode
	}{
		"unknown group":           {withReads("workspace.secrets"), CodeComponentUnknown},
		"operation id as a group": {withReads("workspace.tasks.list"), CodeComponentUnknown},
		"group listed twice":      {withReads("workspace.tickets", "workspace.tickets"), CodeComponentDuplicate},
		"operations with no service": {func(d map[string]any) {
			d["dashboard"].(map[string]any)["operations"] = []string{"status.read"}
		}, CodeComponentUnknown},
		"unknown service": {func(d map[string]any) {
			d["dashboard"].(map[string]any)["service_id"] = "missing"
			d["dashboard"].(map[string]any)["operations"] = []string{"status.read"}
		}, CodeComponentUnknown},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := ParseSurfaceContribution(dashboardOnlyManifest(tc.mutate)); !ContributionErrorIs(err, tc.code) {
				t.Fatalf("error = %v, want %s", err, tc.code)
			}
		})
	}
}

// A plugin with a background program may let its page call its own
// operations, but only ones its service declares, and none that wear a data
// group's name.
func TestDashboardServiceOperationsMustBelongToTheService(t *testing.T) {
	var document map[string]any
	if err := json.Unmarshal(canonicalSurfaceFixture(t), &document); err != nil {
		t.Fatal(err)
	}
	document["requires_host_features"] = []string{HostFeaturePluginDashboardV1}
	service := document["services"].([]any)[0].(map[string]any)
	serviceID := service["id"].(string)
	operationID := service["operations"].([]any)[0].(map[string]any)["id"].(string)
	document["dashboard"] = map[string]any{
		"label": "Releases", "entry_asset": "ui/dashboard.html",
		"service_id": serviceID, "operations": []string{operationID},
	}
	data, _ := json.Marshal(document)
	if _, err := ParseSurfaceContribution(data); err != nil {
		t.Fatalf("a declared service operation was refused: %v", err)
	}

	document["dashboard"].(map[string]any)["operations"] = []string{"not.declared"}
	data, _ = json.Marshal(document)
	if _, err := ParseSurfaceContribution(data); !ContributionErrorIs(err, CodeComponentUnknown) {
		t.Fatalf("undeclared service operation error = %v", err)
	}

	service["operations"].([]any)[0].(map[string]any)["id"] = workspacedashboard.OpWorkspaceSummary
	document["dashboard"].(map[string]any)["operations"] = []string{workspacedashboard.OpWorkspaceSummary}
	// Keep every other reference to the renamed operation consistent.
	capability := document["capabilities"].([]any)[0].(map[string]any)
	data, _ = json.Marshal(document)
	if strings.Contains(string(data), `"`+operationID+`"`) {
		// The fixture references the operation elsewhere; drop those
		// references so only the collision is under test.
		capability["surfaces"] = []any{}
		capability["agent_operations"] = []any{}
		capability["runtime_provider"] = nil
		data, _ = json.Marshal(document)
	}
	if _, err := ParseSurfaceContribution(data); !ContributionErrorIs(err, CodeComponentDuplicate) ||
		!strings.Contains(err.Error(), "reuses a data group operation id") {
		t.Fatalf("data group operation id reused by a service error = %v", err)
	}
}

// The binding grants exactly the declared groups' reads, with the policies the
// user dashboard uses for the same reads, and nothing else.
func TestDashboardBindingGrantsOnlyTheDeclaredGroups(t *testing.T) {
	contribution, err := ParseSurfaceContribution(dashboardOnlyManifest(func(d map[string]any) {
		d["dashboard"].(map[string]any)["reads"] = []string{"home.projects", "workspace.tickets"}
	}))
	if err != nil {
		t.Fatal(err)
	}
	installed := installedDashboardPlugin(t, true)
	installed.WorkspaceSurfaces = contribution
	registry := workspacesurface.NewRegistry()
	lifecycle := NewSurfaceLifecycle(registry, nil)
	data := &recordingDataRuntime{}
	lifecycle.SetDashboardDataRuntime(data)
	if err := lifecycle.RegisterInstalled(installed); err != nil {
		t.Fatal(err)
	}
	surface, _ := registry.Surface(DashboardKey("dashboard-demo"))
	want := []string{workspacedashboard.OpHomeProjectsList, workspacedashboard.OpTasksList}
	if !slices.Equal(surface.Surface.OperationIDs, want) || surface.Surface.ConfirmationEnabled {
		t.Fatalf("surface operations = %v confirmation=%v", surface.Surface.OperationIDs, surface.Surface.ConfirmationEnabled)
	}
	binding, _ := registry.Binding(surface.Key)
	if len(binding.Operations) != 2 {
		t.Fatalf("binding operations = %v", binding.Operations)
	}
	_, policies := workspacedashboard.OperationsForGroups([]string{"workspace.tickets"})
	tickets := binding.Operations[workspacedashboard.OpTasksList]
	if tickets.Policy != workspacesurface.PolicyReadOnly || string(tickets.OutputSchema) != string(policies[workspacedashboard.OpTasksList].OutputSchema) {
		t.Fatalf("tickets policy = %+v", tickets)
	}
	if _, err := binding.Runtime.Invoke(t.Context(), workspacesurface.Invocation{Operation: workspacedashboard.OpTasksList}); err != nil {
		t.Fatalf("declared read did not reach the data runtime: %v", err)
	}
	if data.calls != 1 {
		t.Fatalf("data runtime calls = %d", data.calls)
	}
	if _, err := binding.Runtime.Invoke(t.Context(), workspacesurface.Invocation{Operation: "workspace.notes.list"}); err == nil || data.calls != 1 {
		t.Fatalf("an undeclared read reached the data runtime: %v (calls %d)", err, data.calls)
	}
}

type recordingDataRuntime struct{ calls int }

func (r *recordingDataRuntime) Status(context.Context, workspacesurface.WorkspaceContext) (workspacesurface.StationStatus, error) {
	return workspacesurface.StationStatus{State: workspacesurface.StationReady}, nil
}

func (r *recordingDataRuntime) Invoke(context.Context, workspacesurface.Invocation) (workspacesurface.Result, error) {
	r.calls++
	return workspacesurface.Result{Output: json.RawMessage(`{"tasks":[]}`)}, nil
}

func installedDashboardPlugin(t *testing.T, enabled bool) InstalledPlugin {
	t.Helper()
	contribution, err := ParseSurfaceContribution(dashboardOnlyManifest(nil))
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "dashboard"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "dashboard", "index.html"), []byte("<!doctype html><title>Releases</title>"), 0o600); err != nil {
		t.Fatal(err)
	}
	return InstalledPlugin{
		Name: "dashboard-demo", Version: "0.1.0", InstallDir: dir,
		WorkspaceSurfaces: contribution, ComponentFingerprint: "abc123",
		Generation: 3, Enabled: enabled,
	}
}

func TestDashboardRegistersAsAFullPageSurfaceWithoutAService(t *testing.T) {
	registry := workspacesurface.NewRegistry()
	lifecycle := NewSurfaceLifecycle(registry, nil)
	installed := installedDashboardPlugin(t, true)
	if err := lifecycle.RegisterInstalled(installed); err != nil {
		t.Fatalf("register dashboard plugin: %v", err)
	}
	surface, ok := registry.Surface(DashboardKey("dashboard-demo"))
	if !ok {
		t.Fatalf("dashboard is not registered; surfaces = %+v", registry.Surfaces())
	}
	if surface.Key != "plugin:dashboard-demo:dashboard:main" || !IsDashboardSurface(surface) ||
		surface.Surface.Label != "Releases" || !surface.Available || surface.Owner.Generation != 3 {
		t.Fatalf("registered dashboard = %+v", surface)
	}
	binding, ok := registry.Binding(surface.Key)
	if !ok || binding.AssetRoot != installed.InstallDir || binding.AssetVersion != "abc123" ||
		binding.EntryAsset != "dashboard/index.html" || binding.Runtime == nil || len(binding.Operations) != 0 {
		t.Fatalf("dashboard binding = %+v ok=%v", binding, ok)
	}
	asset, err := workspacesurface.ReadAsset(binding, binding.EntryAsset)
	if err != nil || !strings.Contains(string(asset.Data), "Releases") {
		t.Fatalf("dashboard entry asset = %+v, %v", asset, err)
	}

	// Disable, update and uninstall remove it at the owner's generation fence.
	if err := lifecycle.Unregister("dashboard-demo", 3); err != nil {
		t.Fatal(err)
	}
	if _, ok := registry.Surface(surface.Key); ok {
		t.Fatal("dashboard survived unregistering its plugin")
	}
}

func TestDisabledPluginPublishesItsDashboardWithoutABinding(t *testing.T) {
	registry := workspacesurface.NewRegistry()
	lifecycle := NewSurfaceLifecycle(registry, nil)
	if err := lifecycle.RegisterInstalled(installedDashboardPlugin(t, false)); err != nil {
		t.Fatal(err)
	}
	surface, ok := registry.Surface(DashboardKey("dashboard-demo"))
	if !ok || surface.Available || surface.UnavailableCode != "plugin_disabled" {
		t.Fatalf("disabled dashboard = %+v ok=%v", surface, ok)
	}
	if _, ok := registry.Binding(surface.Key); ok {
		t.Fatal("a disabled plugin's dashboard has a usable binding")
	}
}

func TestDashboardFilesAreInTheTrustedAssetDigest(t *testing.T) {
	installed := installedDashboardPlugin(t, true)
	descriptor := PluginDescriptor{InstallDir: installed.InstallDir, WorkspaceSurfaces: installed.WorkspaceSurfaces}
	before, err := resolvePluginAssetDigest(descriptor)
	if err != nil || before == "" {
		t.Fatalf("digest = %q, %v", before, err)
	}
	if err := os.WriteFile(filepath.Join(installed.InstallDir, "dashboard", "app.js"), []byte("console.log(1)"), 0o600); err != nil {
		t.Fatal(err)
	}
	after, err := resolvePluginAssetDigest(descriptor)
	if err != nil || after == before {
		t.Fatalf("adding a dashboard file did not change the digest: %q -> %q (%v)", before, after, err)
	}
}

// The copyable example in examples/plugins/dashboard-demo validates with the
// same strict loader install uses, has no background program, and registers a
// dashboard that grants exactly its declared reads (PRD 41).
func TestDashboardExamplePluginValidatesAndRegisters(t *testing.T) {
	root, err := filepath.Abs(filepath.Join("..", "..", "examples", "plugins", "dashboard-demo"))
	if err != nil {
		t.Fatal(err)
	}
	descriptor, err := Load(root, "", "")
	if err != nil {
		t.Fatalf("validate example: %v", err)
	}
	if err := prepareTrustedBlueprints(&descriptor); err != nil {
		t.Fatalf("resolve example blueprint: %v", err)
	}
	// The Home package is content-only (a Home and a dashboard, no blueprint),
	// which is the shape the reviewed Home upgrade can update.
	contribution := descriptor.WorkspaceSurfaces
	if contribution == nil || contribution.Dashboard == nil || len(contribution.Services) != 0 ||
		len(contribution.AssistantProgramHomes) != 1 || len(descriptor.ResolvedBlueprints) != 0 || descriptor.TrustedAssetDigest == "" {
		t.Fatalf("example components = %+v", descriptor)
	}
	attachment := contribution.AssistantProgramHomes[0].AllowedProjectAttachments
	if len(attachment) != 1 || attachment[0].ProviderPluginID != "dashboard-demo-projects" {
		t.Fatalf("example Home attachments = %+v", attachment)
	}

	// Its projects come from the companion example, whose blueprint names this
	// Home.
	projectsRoot, err := filepath.Abs(filepath.Join("..", "..", "examples", "plugins", "dashboard-demo-projects"))
	if err != nil {
		t.Fatal(err)
	}
	projects, err := Load(projectsRoot, "", "")
	if err != nil {
		t.Fatalf("validate example projects plugin: %v", err)
	}
	if err := prepareTrustedBlueprints(&projects); err != nil || len(projects.ResolvedBlueprints) != 1 {
		t.Fatalf("resolve example projects blueprint: %+v, %v", projects.ResolvedBlueprints, err)
	}
	registry := workspacesurface.NewRegistry()
	lifecycle := NewSurfaceLifecycle(registry, nil)
	lifecycle.SetDashboardDataRuntime(&recordingDataRuntime{})
	installed := InstalledPlugin{
		Name: descriptor.Name, Version: descriptor.Version, InstallDir: descriptor.InstallDir,
		WorkspaceSurfaces: contribution, ComponentFingerprint: trustedComponentFingerprint(descriptor),
		Generation: 1, Enabled: true,
	}
	if err := lifecycle.RegisterInstalled(installed); err != nil {
		t.Fatalf("register example: %v", err)
	}
	surface, ok := registry.Surface(DashboardKey("dashboard-demo"))
	if !ok || surface.Surface.Label != "Releases" {
		t.Fatalf("example dashboard = %+v", surface)
	}
	// The example also reads one public outside service (PRD 41).
	want := []string{workspacedashboard.OpWorkspaceSummary, workspacedashboard.OpTasksList, workspacedashboard.OpHomeProjectsList, "outside.fetch"}
	if !slices.Equal(surface.Surface.OperationIDs, want) {
		t.Fatalf("example operations = %v", surface.Surface.OperationIDs)
	}
	binding, _ := registry.Binding(surface.Key)
	for _, asset := range []string{"dashboard/index.html", "dashboard/dashboard.js", "dashboard/dashboard.css", "dashboard/ori-bridge.js"} {
		if _, err := workspacesurface.ReadAsset(binding, asset); err != nil {
			t.Fatalf("example asset %s: %v", asset, err)
		}
	}
}

func homeOf(pluginID string, independent bool) *workspace.Workspace {
	ws := &workspace.Workspace{ID: "home-1", Kind: "group"}
	state := &workspace.AssistantProgramState{
		SchemaVersion: 2,
		Key:           workspace.AssistantProgramKey{OwnerUserID: "local", ProgramID: "home"},
	}
	if independent {
		state.HomeProvider = &workspace.AssistantProgramHomeOwner{PluginID: pluginID, ProgramID: "home"}
	} else {
		state.Key.PluginID = pluginID
	}
	ws.SetAssistantProgramState(state)
	return ws
}

func TestDashboardAttachesToItsPluginsHomeAndCapabilityWorkspaces(t *testing.T) {
	if !DashboardAttachedTo(homeOf("dashboard-demo", true), "dashboard-demo") {
		t.Error("an independent Home from the plugin did not get its dashboard")
	}
	if !DashboardAttachedTo(homeOf("Dashboard-Demo", false), "dashboard-demo") {
		t.Error("a combined Home from the plugin did not get its dashboard")
	}
	if DashboardAttachedTo(homeOf("another-plugin", true), "dashboard-demo") {
		t.Error("another plugin's Home got this plugin's dashboard")
	}

	ordinary := &workspace.Workspace{ID: "plain"}
	if DashboardAttachedTo(ordinary, "dashboard-demo") {
		t.Error("an ordinary workspace got the dashboard")
	}
	owner := workspace.CapabilityOwner{Kind: workspace.CapabilityOwnerPlugin, PluginID: "dashboard-demo", PluginVersion: "0.1.0"}
	if _, err := ordinary.AddInstalledCapability(workspace.InstalledCapability{
		ID: "demo-tools", Version: 1, InstalledAt: time.Now(), Source: workspace.InstallSourceInPlace, Owner: &owner,
	}); err != nil {
		t.Fatal(err)
	}
	if !DashboardAttachedTo(ordinary, "dashboard-demo") {
		t.Error("a workspace carrying the plugin's capability did not get its dashboard")
	}
	if DashboardAttachedTo(ordinary, "another-plugin") {
		t.Error("another plugin's dashboard attached through this plugin's capability")
	}

	project := homeOf("dashboard-demo", true)
	project.SetAssistantProjectLink(&workspace.AssistantProjectLink{StationWorkspaceID: "home-1"})
	if DashboardAttachedTo(project, "dashboard-demo") {
		t.Error("a project linked to the Home got the Home's dashboard")
	}
	if DashboardAttachedTo(nil, "dashboard-demo") || DashboardAttachedTo(homeOf("dashboard-demo", true), " ") {
		t.Error("a missing workspace or plugin id attached")
	}
}
