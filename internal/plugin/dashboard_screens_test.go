package plugin

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspacedashboard"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// screensManifest is a dashboard page that reads the Home's projects and may
// ask Ori to show its own screen for one, requiring the feature unless told
// not to.
func screensManifest(requireFeature bool, mutate func(map[string]any)) []byte {
	return dashboardOnlyManifest(func(d map[string]any) {
		dashboard := d["dashboard"].(map[string]any)
		dashboard["reads"] = []string{"home.projects"}
		dashboard["screens"] = []string{workspacedashboard.ScreenHomeProject}
		if requireFeature {
			d["requires_host_features"] = []string{HostFeaturePluginDashboardV1, HostFeaturePluginDashboardScreensV1}
		}
		if mutate != nil {
			mutate(d)
		}
	})
}

// Asking Ori to show a screen of its own has a host feature of its own. A page
// that declares a screen without requiring the feature is refused as a feature
// the host lacks: that is the code a release resolver steps down from, and an
// Ori from before screens refuses the feature's name the same way, before it
// ever meets the `screens` key it could not decode.
func TestDashboardScreensRequireTheirFeature(t *testing.T) {
	if !slices.Contains(HostFeatures(), HostFeaturePluginDashboardScreensV1) {
		t.Fatal("this build does not advertise the feature")
	}
	_, err := ParseSurfaceContribution(screensManifest(false, nil))
	if !ContributionErrorIs(err, CodeHostFeatureUnsupported) || !strings.Contains(err.Error(), HostFeaturePluginDashboardScreensV1) {
		t.Fatalf("without the feature: error = %v", err)
	}
	contribution, err := ParseSurfaceContribution(screensManifest(true, nil))
	if err != nil {
		t.Fatalf("with the feature: %v", err)
	}
	if !contribution.Dashboard.AsksForScreens() || !slices.Equal(contribution.Dashboard.Screens, []string{workspacedashboard.ScreenHomeProject}) {
		t.Fatalf("screens = %v", contribution.Dashboard.Screens)
	}
	if public := contribution.Dashboard.Public(); !slices.Equal(public.Screens, []string{workspacedashboard.ScreenHomeProject}) {
		t.Fatalf("public screens = %v", public.Screens)
	}
	// The feature alone asks for nothing.
	if _, err := ParseSurfaceContribution(dashboardOnlyManifest(func(d map[string]any) {
		d["requires_host_features"] = []string{HostFeaturePluginDashboardV1, HostFeaturePluginDashboardScreensV1}
	})); err != nil {
		t.Fatalf("the feature without a screen: %v", err)
	}
	var none *ContributedDashboard
	if none.AsksForScreens() || (&ContributedDashboard{Reads: []string{"home.projects"}}).AsksForScreens() {
		t.Fatal("a dashboard without a screen reports one")
	}
}

// The vocabulary is closed: an unknown screen, a screen listed twice, and a
// plugin operation named like a screen's are each refused.
func TestDashboardScreensAreAClosedList(t *testing.T) {
	for name, tc := range map[string]struct {
		mutate func(map[string]any)
		code   ContributionErrorCode
	}{
		"unknown screen": {func(d map[string]any) {
			d["dashboard"].(map[string]any)["screens"] = []string{"home.settings"}
		}, CodeComponentUnknown},
		"an operation is not a screen": {func(d map[string]any) {
			d["dashboard"].(map[string]any)["screens"] = []string{workspacedashboard.OpHomeProjectShow}
		}, CodeComponentUnknown},
		"listed twice": {func(d map[string]any) {
			d["dashboard"].(map[string]any)["screens"] = []string{workspacedashboard.ScreenHomeProject, workspacedashboard.ScreenHomeProject}
		}, CodeComponentDuplicate},
	} {
		_, err := ParseSurfaceContribution(screensManifest(true, tc.mutate))
		if !ContributionErrorIs(err, tc.code) {
			t.Fatalf("%s: error = %v, want %s", name, err, tc.code)
		}
	}
	// A plugin's own operation may not wear a screen's operation id: the
	// browser host opens Ori's screen for that id.
	contribution := &SurfaceContribution{
		Services: []ContributedService{{ID: "svc", Operations: []ContributedOperation{{ID: workspacedashboard.OpHomeProjectShow}}}},
		Dashboard: &ContributedDashboard{
			Label: "Songs", EntryAsset: "dashboard/index.html",
			ServiceID: "svc", Operations: []string{workspacedashboard.OpHomeProjectShow},
		},
	}
	if err := validateDashboard(contribution); !ContributionErrorIs(err, CodeComponentDuplicate) {
		t.Fatalf("a plugin operation named like a screen's: error = %v", err)
	}
}

// A record installed before screens existed was never checked for that name.
// Registered now, its plugin operation named like a screen's ask is left out:
// the page host opens Ori's screen on that id, so a plugin must never be the
// one answering it. The plugin's other operations are untouched.
func TestAnOlderInstallCannotAnswerAScreenAskItself(t *testing.T) {
	installed := installedDashboardPlugin(t, true)
	installed.WorkspaceSurfaces = &SurfaceContribution{Dashboard: &ContributedDashboard{
		Label: "Songs", EntryAsset: "dashboard/index.html", ServiceID: "svc",
		Operations: []string{workspacedashboard.OpHomeProjectShow, "release.status"},
	}}
	service := &dashboardService{operations: map[string]ContributedOperation{
		workspacedashboard.OpHomeProjectShow: {ID: workspacedashboard.OpHomeProjectShow, Policy: string(workspacesurface.PolicyReadOnly)},
		"release.status":                     {ID: "release.status", Policy: string(workspacesurface.PolicyReadOnly)},
	}}
	capability, binding := dashboardRegistration(installed, true, &recordingDataRuntime{}, nil, service)
	if got := capability.Surfaces[0].OperationIDs; !slices.Equal(got, []string{"release.status"}) {
		t.Fatalf("surface operations = %v", got)
	}
	if binding == nil {
		t.Fatal("no binding")
	}
	if _, ok := binding.Operations[workspacedashboard.OpHomeProjectShow]; ok || len(binding.Operations) != 1 {
		t.Fatalf("bound operations = %v", binding.Operations)
	}
	// Declared properly, the ask is Ori's own, once, whatever else is listed.
	installed.WorkspaceSurfaces.Dashboard.Screens = []string{workspacedashboard.ScreenHomeProject}
	capability, binding = dashboardRegistration(installed, true, &recordingDataRuntime{}, nil, service)
	want := []string{workspacedashboard.OpHomeProjectShow, "release.status"}
	if got := capability.Surfaces[0].OperationIDs; !slices.Equal(got, want) {
		t.Fatalf("surface operations with the screen declared = %v", got)
	}
	runtime, ok := binding.Runtime.(dashboardRuntime)
	if !ok {
		t.Fatalf("binding runtime is %T", binding.Runtime)
	}
	if _, own := runtime.groupOps[workspacedashboard.OpHomeProjectShow]; !own {
		t.Fatal("the declared ask is not served by Ori's own runtime")
	}
}

// A screen is a page's field: beside a file tree it makes a page, so a tree
// that names one without a whole page is a malformed tree.
func TestAScreenBesideAFileTreeIsAPageField(t *testing.T) {
	tree := &ContributedDashboard{FileTree: &DashboardFileTree{}}
	if tree.HasPage() {
		t.Fatal("a tree alone reports a page")
	}
	tree.Screens = []string{workspacedashboard.ScreenHomeProject}
	if !tree.HasPage() {
		t.Fatal("a tree that names a screen does not report a page")
	}
}

// The screen is granted and disclosed from the one declaration: the page gets
// the screen's one operation after its reads, with no confirmation step of the
// plugin's, and the owner is told in plain words which screen of Ori's it is
// and that the page changes nothing through it.
func TestDashboardScreenIsGrantedAndDisclosed(t *testing.T) {
	contribution, err := ParseSurfaceContribution(screensManifest(true, nil))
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
	want := []string{workspacedashboard.OpHomeProjectsList, workspacedashboard.OpHomeProjectShow}
	if !slices.Equal(surface.Surface.OperationIDs, want) || surface.Surface.ConfirmationEnabled {
		t.Fatalf("surface operations = %v confirmation=%v", surface.Surface.OperationIDs, surface.Surface.ConfirmationEnabled)
	}
	binding, bound := registry.Binding(surface.Key)
	if !bound {
		t.Fatal("the dashboard has no binding")
	}
	operation, ok := binding.Operations[workspacedashboard.OpHomeProjectShow]
	if !ok || operation.Policy != workspacesurface.PolicyReadOnly {
		t.Fatalf("screen operation = %+v (bound %v)", operation, ok)
	}
	// The ask goes to Ori's own read-only runtime, never to a plugin service.
	if _, err := binding.Runtime.Invoke(t.Context(), workspacesurface.Invocation{Operation: workspacedashboard.OpHomeProjectShow}); err != nil || data.calls != 1 {
		t.Fatalf("screen ask: calls=%d err=%v", data.calls, err)
	}

	disclosure := BuildDashboardDisclosure(contribution)
	if disclosure == nil || len(disclosure.Screens) != 1 {
		t.Fatalf("disclosure = %+v", disclosure)
	}
	screen := disclosure.Screens[0]
	if screen.ID != workspacedashboard.ScreenHomeProject || screen.Label != "A project" ||
		!strings.Contains(screen.Detail, "Ori's own screen for the project you pick on the page") {
		t.Fatalf("screen disclosure = %+v", screen)
	}
	report := TrustReport{Name: "dashboard-demo", Dashboard: disclosure}.String()
	for _, line := range []string{
		"    " + DashboardScreensHeading + ":\n",
		"      - A project — on a Home: Ori's own screen for the project you pick on the page\n",
		"      " + DashboardScreensNotice + "\n",
	} {
		if !strings.Contains(report, line) {
			t.Fatalf("the install prompt does not say %q:\n%s", line, report)
		}
	}
	if strings.Index(report, DashboardScreensHeading) < strings.Index(report, "Reads from the workspace it is opened in") {
		t.Fatalf("the screens come before what the page reads:\n%s", report)
	}
	// A page that declares no screen says nothing about screens.
	plain, err := ParseSurfaceContribution(dashboardOnlyManifest(nil))
	if err != nil {
		t.Fatal(err)
	}
	if got := BuildDashboardDisclosure(plain); len(got.Screens) != 0 ||
		strings.Contains(TrustReport{Dashboard: got}.String(), DashboardScreensHeading) {
		t.Fatalf("a page with no screen discloses one: %+v", got)
	}
	encoded, err := json.Marshal(BuildDashboardDisclosure(plain))
	if err != nil || strings.Contains(string(encoded), "Screens") {
		t.Fatalf("an empty screens list is sent: %s, %v", encoded, err)
	}
}

// The schema an author validates against names the host's screens, in order,
// and no more of them than there are.
func TestSchemaNamesTheHostsScreens(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("schema", "workspace-surface-v1.schema.json"))
	if err != nil {
		t.Fatal(err)
	}
	var schema struct {
		Defs map[string]struct {
			Properties map[string]struct {
				MaxItems int `json:"maxItems"`
				Items    struct {
					Enum []string `json:"enum"`
				} `json:"items"`
			} `json:"properties"`
		} `json:"$defs"`
	}
	if err := json.Unmarshal(data, &schema); err != nil {
		t.Fatal(err)
	}
	var screens []string
	for _, screen := range workspacedashboard.Screens() {
		screens = append(screens, screen.ID)
	}
	declared, ok := schema.Defs["dashboard"].Properties["screens"]
	if !ok || !slices.Equal(declared.Items.Enum, screens) || declared.MaxItems != len(screens) {
		t.Fatalf("schema screens = %+v, host = %v", declared, screens)
	}
	if _, ok := schema.Defs["dashboardFileTree"].Properties["screens"]; ok {
		t.Fatal("a file tree alone takes a screen in the schema")
	}
}
