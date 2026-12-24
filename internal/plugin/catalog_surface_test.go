package plugin

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

const catalogSurfaceKey = "plugin:workspace-surface-demo:resource-catalog:main"

// catalogSurfaceManifest is the resource catalog fixture with a pop-up.
func catalogSurfaceManifest(t *testing.T, mutate func(root, surface map[string]any)) []byte {
	t.Helper()
	return resourceCatalogContributionJSON(t, func(root map[string]any) {
		root["requires_host_features"] = append(root["requires_host_features"].([]any), HostFeatureResourceCatalogSurfaceV1)
		service := root["services"].([]any)[0].(map[string]any)
		var reads []any
		for _, operation := range service["operations"].([]any) {
			if declared := operation.(map[string]any); declared["policy"] == string(workspacesurface.PolicyReadOnly) {
				reads = append(reads, declared["id"])
			}
		}
		surface := map[string]any{
			"label": "Session rules", "description": "Rules for every session.",
			"icon": map[string]any{"kind": "host", "value": "sliders"}, "entry_asset": "ui/rules.html",
			"modal": map[string]any{"width": 1100, "height": 760}, "service_id": "demo-service",
			"operations": reads[:1],
		}
		root["resource_catalog_surface"] = surface
		if mutate != nil {
			mutate(root, surface)
		}
	})
}

func installedCatalogSurfacePlugin(t *testing.T, enabled bool) InstalledPlugin {
	t.Helper()
	contribution, err := ParseSurfaceContribution(catalogSurfaceManifest(t, nil))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "ui"), 0o750); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"rules.html", "index.html"} {
		if err := os.WriteFile(filepath.Join(dir, "ui", name), []byte("<!doctype html><title>Rules</title>"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return InstalledPlugin{
		Name: contribution.Name, Version: contribution.Version, InstallDir: dir, WorkspaceSurfaces: contribution,
		ComponentFingerprint: "abc123", Generation: 4, Enabled: enabled,
		ResolvedArtifacts: []ResolvedArtifact{{ServiceID: "demo-service", ArtifactID: "demo", ManagedPath: "/managed/demo", Available: true}},
	}
}

func TestCatalogSurface_IsDeclaredBesideTheCatalogNotInsideIt(t *testing.T) {
	contribution, err := ParseSurfaceContribution(catalogSurfaceManifest(t, nil))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	// Ori stores the catalog declaration in the workspace with each inspection,
	// so nothing of the pop-up may be in it.
	declaration, err := contribution.ResourceCatalogDeclaration()
	if err != nil || declaration == nil {
		t.Fatalf("declaration = %+v, %v", declaration, err)
	}
	stored, err := json.Marshal(declaration)
	if err != nil {
		t.Fatal(err)
	}
	for _, leaked := range []string{"Session rules", "rules.html"} {
		if strings.Contains(string(stored), leaked) {
			t.Fatalf("the stored catalog declaration carries the pop-up: %s", stored)
		}
	}
	public, err := json.Marshal(contribution.Public())
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(public), `"resource_catalog_surface":{"label":"Session rules"`) || strings.Contains(string(public), "rules.html") {
		t.Fatalf("public projection = %s", public)
	}
}

// An Ori from before this feature refuses the release by name, before it reads
// the key it does not know, so its resolver keeps an earlier release.
func TestCatalogSurface_IsRefusedByAnOlderHost(t *testing.T) {
	contribution := &SurfaceContribution{}
	if err := json.Unmarshal(catalogSurfaceManifest(t, nil), contribution); err != nil {
		t.Fatal(err)
	}
	older := slices.DeleteFunc(HostFeatures(), func(feature string) bool { return feature == HostFeatureResourceCatalogSurfaceV1 })
	if err := contribution.ValidateForHost(SurfaceProtocolVersion, older); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("older host error = %v", err)
	}
}

func TestCatalogSurface_RefusesBrokenDeclarations(t *testing.T) {
	cases := map[string]struct {
		mutate func(root, surface map[string]any)
		code   ContributionErrorCode
	}{
		"feature not required": {func(root, _ map[string]any) {
			root["requires_host_features"] = slices.DeleteFunc(root["requires_host_features"].([]any), func(f any) bool { return f == HostFeatureResourceCatalogSurfaceV1 })
		}, CodeHostFeatureUnsupported},
		"no catalog": {func(root, _ map[string]any) { delete(root, "resource_catalog") }, CodeContributionInvalid},
		"reserved capability id": {func(root, _ map[string]any) {
			root["capabilities"].([]any)[0].(map[string]any)["id"] = CatalogSurfaceCapabilityID
		}, CodeComponentDuplicate},
		"no label":            {func(_, s map[string]any) { s["label"] = "" }, CodeContributionInvalid},
		"a long label":        {func(_, s map[string]any) { s["label"] = strings.Repeat("a", 41) }, CodeContributionInvalid},
		"a spaced label":      {func(_, s map[string]any) { s["label"] = " Rules" }, CodeContributionInvalid},
		"an escaping asset":   {func(_, s map[string]any) { s["entry_asset"] = "../rules.html" }, CodeAssetPathInvalid},
		"an asset not a page": {func(_, s map[string]any) { s["entry_asset"] = "ui/rules.js" }, CodeAssetPathInvalid},
		"an icon of its own":  {func(_, s map[string]any) { s["icon"].(map[string]any)["kind"] = "asset" }, CodeContributionInvalid},
		"too wide":            {func(_, s map[string]any) { s["modal"].(map[string]any)["width"] = 1601 }, CodeContributionInvalid},
		"unknown service":     {func(_, s map[string]any) { s["service_id"] = "other-service" }, CodeComponentUnknown},
		"no operations":       {func(_, s map[string]any) { s["operations"] = []any{} }, CodeContributionInvalid},
		"unknown operation":   {func(_, s map[string]any) { s["operations"] = []any{"rules.erase"} }, CodeComponentUnknown},
		"repeated operation": {func(_, s map[string]any) {
			s["operations"] = append(s["operations"].([]any), s["operations"].([]any)[0])
		}, CodeComponentDuplicate},
		"operation that needs a confirmation": {func(root, s map[string]any) {
			for _, operation := range root["services"].([]any)[0].(map[string]any)["operations"].([]any) {
				if declared := operation.(map[string]any); declared["policy"] == string(workspacesurface.PolicyConfirmationRequired) {
					s["operations"] = []any{declared["id"]}
					return
				}
			}
			panic("the fixture has no confirmed operation")
		}, CodeOperationPolicyInvalid},
	}
	for name, test := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := ParseSurfaceContribution(catalogSurfaceManifest(t, test.mutate)); !ContributionErrorIs(err, test.code) {
				t.Fatalf("err = %v, want %s", err, test.code)
			}
		})
	}
	// The limit is in characters, whatever a character takes.
	if _, err := ParseSurfaceContribution(catalogSurfaceManifest(t, func(_, s map[string]any) { s["label"] = strings.Repeat("🎚", 40) })); err != nil {
		t.Fatalf("40 characters were refused: %v", err)
	}
	// A capability's own surface cannot ask for the catalog page.
	_, err := ParseSurfaceContribution(catalogSurfaceManifest(t, func(root, _ map[string]any) {
		surfaces := root["capabilities"].([]any)[0].(map[string]any)["surfaces"].([]any)
		surfaces[0].(map[string]any)["placement"] = workspacesurface.PlacementResourceCatalog
	}))
	if err == nil {
		t.Fatal("a capability surface was accepted on the catalog page")
	}
}

func TestCatalogSurface_RegistersWithItsOwnOperationsOnly(t *testing.T) {
	registry := workspacesurface.NewRegistry()
	lifecycle := NewSurfaceLifecycle(registry, workspacesurface.NewServiceManager(nil))
	installed := installedCatalogSurfacePlugin(t, true)
	if err := lifecycle.RegisterInstalled(installed); err != nil {
		t.Fatalf("register: %v", err)
	}
	surface, ok := registry.Surface(catalogSurfaceKey)
	if !ok || !IsCatalogSurface(surface) || IsDashboardSurface(surface) || !surface.Available ||
		surface.Surface.Label != "Session rules" || surface.Owner.Generation != 4 || len(surface.Capability.AgentOperationIDs) != 0 {
		t.Fatalf("registered pop-up = %+v ok=%v", surface, ok)
	}
	binding, ok := registry.Binding(surface.Key)
	if !ok || binding.EntryAsset != "ui/rules.html" || len(binding.Operations) != 1 {
		t.Fatalf("binding = %+v ok=%v", binding, ok)
	}
	// The plugin's other surfaces are not catalog pop-ups.
	for _, other := range registry.Surfaces() {
		if other.Key != surface.Key && IsCatalogSurface(other) {
			t.Fatalf("%s is taken for a catalog pop-up", other.Key)
		}
	}
	// Listing it asks the plugin's program nothing: there is no program at the
	// managed path, and the status is still ready.
	status, err := binding.Runtime.Status(t.Context(), workspacesurface.WorkspaceContext{})
	if err != nil || status.State != workspacesurface.StationReady {
		t.Fatalf("status = %+v, %v", status, err)
	}
	if err := lifecycle.Unregister(installed.Name, 4); err != nil {
		t.Fatal(err)
	}
	if _, ok := registry.Surface(catalogSurfaceKey); ok {
		t.Fatal("the pop-up survived its plugin")
	}
}

func TestCatalogSurface_HasNoBindingWhenItCannotRun(t *testing.T) {
	for name, installed := range map[string]InstalledPlugin{
		"plugin_disabled":      installedCatalogSurfacePlugin(t, false),
		"platform_unsupported": installedCatalogSurfacePlugin(t, true),
	} {
		t.Run(name, func(t *testing.T) {
			if name == "platform_unsupported" {
				installed.ResolvedArtifacts = nil
			}
			registry := workspacesurface.NewRegistry()
			if err := NewSurfaceLifecycle(registry, workspacesurface.NewServiceManager(nil)).RegisterInstalled(installed); err != nil {
				t.Fatal(err)
			}
			surface, ok := registry.Surface(catalogSurfaceKey)
			if !ok || surface.Available || surface.UnavailableCode != name {
				t.Fatalf("surface = %+v ok=%v", surface, ok)
			}
			if _, ok := registry.Binding(catalogSurfaceKey); ok {
				t.Fatal("an unavailable pop-up has a usable binding")
			}
		})
	}
}

func TestCatalogSurface_IsDisclosedAndItsFilesAreTrusted(t *testing.T) {
	installed := installedCatalogSurfacePlugin(t, true)
	// Its folder is its own here, so only the pop-up's entry can put it in the digest.
	installed.WorkspaceSurfaces.CatalogSurface.EntryAsset = "rules/index.html"
	if err := os.MkdirAll(filepath.Join(installed.InstallDir, "rules"), 0o750); err != nil {
		t.Fatal(err)
	}
	page := filepath.Join(installed.InstallDir, "rules", "index.html")
	if err := os.WriteFile(page, []byte("one"), 0o600); err != nil {
		t.Fatal(err)
	}
	descriptor := PluginDescriptor{Name: installed.Name, InstallDir: installed.InstallDir, WorkspaceSurfaces: installed.WorkspaceSurfaces}
	before, err := resolvePluginAssetDigest(descriptor)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(page, []byte("two"), 0o600); err != nil {
		t.Fatal(err)
	}
	if after, err := resolvePluginAssetDigest(descriptor); err != nil || after == before {
		t.Fatalf("changing the pop-up's page kept the digest %q (%v)", after, err)
	}
	report := BuildTrustReport(descriptor)
	if !slices.ContainsFunc(report.Surfaces, func(s SurfaceDisclosure) bool {
		return s.Capability == CatalogSurfaceCapabilityID && s.Label == "Session rules" && s.BrowserUI
	}) {
		t.Fatalf("surfaces disclosed = %+v", report.Surfaces)
	}
	if slices.ContainsFunc(report.SurfaceCapabilities, func(s string) bool { return strings.Contains(s, CatalogSurfaceCapabilityID) }) {
		t.Fatalf("the pop-up is disclosed as a workspace capability: %v", report.SurfaceCapabilities)
	}
}
