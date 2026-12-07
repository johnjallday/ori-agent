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

// pageAndTreeContributionJSON is a Home package whose dashboard declares both
// kinds: the song columns on Files and a page of its own that reads the Home's
// songs. It requires the tree's feature, the page's and the pair's.
func pageAndTreeContributionJSON(t *testing.T, mutate func(root, home, dashboard map[string]any)) []byte {
	t.Helper()
	return treeContributionJSON(t, func(root, home, dashboard map[string]any) {
		root["requires_host_features"] = append(root["requires_host_features"].([]any),
			HostFeaturePluginDashboardV1, HostFeaturePluginDashboardPageAndTreeV1)
		dashboard["label"] = "Songs"
		dashboard["entry_asset"] = "dashboard/index.html"
		dashboard["reads"] = []any{"home.projects", "home.sheet"}
		if mutate != nil {
			mutate(root, home, dashboard)
		}
	})
}

func withoutFeature(root map[string]any, feature string) {
	root["requires_host_features"] = slices.DeleteFunc(root["requires_host_features"].([]any), func(listed any) bool {
		return listed == feature
	})
}

func TestAPageBesideAFileTreeParsesAsBoth(t *testing.T) {
	contribution, err := ParseSurfaceContribution(pageAndTreeContributionJSON(t, nil))
	if err != nil {
		t.Fatalf("a page beside a tree was refused: %v", err)
	}
	dashboard := contribution.Dashboard
	if !dashboard.HasFileTree() || !dashboard.HasPage() || dashboard.Label != "Songs" ||
		dashboard.EntryAsset != "dashboard/index.html" || !slices.Equal(dashboard.Reads, []string{"home.projects", "home.sheet"}) ||
		!slices.Equal(dashboard.FileTree.Labels(), []string{"Last saved", "Tempo", "Length", "Tracks"}) {
		t.Fatalf("dashboard = %+v", dashboard)
	}
	public, err := json.Marshal(contribution.Public().Dashboard)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(public), `"label":"Songs"`) || strings.Contains(string(public), "entry_asset") ||
		!strings.Contains(string(public), `"file_tree":{"columns":[{"id":"last_saved","label":"Last saved"}`) {
		t.Fatalf("public projection = %s", public)
	}
	// Neither part alone is either kind of the other.
	var none *ContributedDashboard
	if none.HasPage() || none.HasFileTree() {
		t.Fatal("a missing dashboard is neither")
	}
}

// The pair needs the tree's feature, the page's and its own. An Ori released
// before the pair knows the first two and would refuse a page field beside a
// tree as invalid, which stops its resolver; the pair's own feature makes that
// Ori refuse the name instead, before decoding, so it steps down.
func TestAPageBesideAFileTreeRequiresAllThreeFeatures(t *testing.T) {
	for _, feature := range []string{HostFeaturePluginDashboardTreeV1, HostFeaturePluginDashboardV1, HostFeaturePluginDashboardPageAndTreeV1} {
		manifest := pageAndTreeContributionJSON(t, func(root, _, _ map[string]any) { withoutFeature(root, feature) })
		_, err := ParseSurfaceContribution(manifest)
		if !ContributionErrorIs(err, CodeHostFeatureUnsupported) || !strings.Contains(err.Error(), feature) {
			t.Fatalf("without %s: %v", feature, err)
		}
	}
	if !slices.Contains(HostFeatures(), HostFeaturePluginDashboardPageAndTreeV1) {
		t.Fatal("the pair's feature is not advertised")
	}
	older := slices.DeleteFunc(HostFeatures(), func(feature string) bool { return feature == HostFeaturePluginDashboardPageAndTreeV1 })
	if err := requiredFeaturesKnown(pageAndTreeContributionJSON(t, nil), older); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("an older host's pre-check = %v", err)
	}
	contribution, err := ParseSurfaceContribution(pageAndTreeContributionJSON(t, nil))
	if err != nil {
		t.Fatal(err)
	}
	if err := contribution.ValidateForHost(SurfaceProtocolVersion, older); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("an older host accepted the pair: %v", err)
	}
	// The pair's feature gates nothing by itself: a tree alone and a page alone
	// still need only their own.
	if _, err := ParseSurfaceContribution(treeContributionJSON(t, nil)); err != nil {
		t.Fatalf("a tree alone: %v", err)
	}
	if _, err := ParseSurfaceContribution(dashboardOnlyManifest(nil)); err != nil {
		t.Fatalf("a page alone: %v", err)
	}
}

// The reviewed music Home package required eight features at 0.9.0, and eight
// was the bound, so it had no room for the pair's two. The bound is sixteen:
// a manifest may require that many of this build's features, and one more is
// refused as a feature the host lacks, never as an invalid manifest, so a host
// with the older bound steps down from a release that needs more.
func TestAManifestMayRequireUpToSixteenHostFeatures(t *testing.T) {
	requiring := func(count int) []byte {
		return pageAndTreeContributionJSON(t, func(root, _, _ map[string]any) {
			features := root["requires_host_features"].([]any)
			for _, feature := range HostFeatures() {
				if len(features) >= count {
					break
				}
				if !slices.Contains(features, any(feature)) {
					features = append(features, feature)
				}
			}
			if len(features) != count {
				t.Fatalf("fixture has %d features, want %d", len(features), count)
			}
			root["requires_host_features"] = features
		})
	}
	for _, count := range []int{9, 10, maxRequiredHostFeatures} {
		if _, err := ParseSurfaceContribution(requiring(count)); err != nil {
			t.Fatalf("%d required features: %v", count, err)
		}
	}
	_, err := ParseSurfaceContribution(requiring(maxRequiredHostFeatures + 1))
	if !ContributionErrorIs(err, CodeHostFeatureUnsupported) || !strings.Contains(err.Error(), "too many host features") {
		t.Fatalf("%d required features: %v", maxRequiredHostFeatures+1, err)
	}
	if len(HostFeatures()) <= maxRequiredHostFeatures {
		t.Fatalf("this build has %d features; the bound of %d cannot be reached", len(HostFeatures()), maxRequiredHostFeatures)
	}
}

// Beside a tree the page is checked exactly as a page alone is, and the tree
// exactly as a tree alone is. Half a page is refused for what is missing.
func TestAPageBesideAFileTreeIsCheckedAsAWholePageAndAWholeTree(t *testing.T) {
	cases := map[string]struct {
		mutate func(root, home, dashboard map[string]any)
		code   ContributionErrorCode
	}{
		"no entry file": {func(_, _, d map[string]any) { delete(d, "entry_asset") }, CodeAssetPathInvalid},
		"no label":      {func(_, _, d map[string]any) { delete(d, "label") }, CodeContributionInvalid},
		"an entry file outside the plugin": {func(_, _, d map[string]any) {
			d["entry_asset"] = "../index.html"
		}, CodeAssetPathInvalid},
		"an unknown data group": {func(_, _, d map[string]any) {
			d["reads"] = []any{"home.projects", "home.everything"}
		}, CodeComponentUnknown},
		"a data group twice": {func(_, _, d map[string]any) {
			d["reads"] = []any{"home.projects", "home.projects"}
		}, CodeComponentDuplicate},
		"operations with no service": {func(_, _, d map[string]any) {
			d["operations"] = []any{"op"}
		}, CodeComponentUnknown},
		"outside hosts without their feature": {func(_, _, d map[string]any) {
			d["hosts"] = []any{map[string]any{"host": "example.com", "reason": "x"}}
		}, CodeHostFeatureUnsupported},
		"a column Ori does not show": {func(_, _, d map[string]any) {
			tree := fileTreeOf(d)
			tree["columns"] = append(tree["columns"].([]any), map[string]any{"id": "stage", "label": "Stage"})
		}, CodeComponentUnknown},
		"no Home for the tree": {func(root, _, _ map[string]any) {
			delete(root, "assistant_program_homes")
			root["requires_host_features"] = []any{HostFeaturePluginDashboardTreeV1, HostFeaturePluginDashboardV1, HostFeaturePluginDashboardPageAndTreeV1}
		}, CodeContributionInvalid},
		"a capability that would share the page's key": {func(root, _, _ map[string]any) {
			root["capabilities"] = []any{map[string]any{"id": "dashboard", "version": 1, "display": map[string]any{"name": "Dashboard"}}}
		}, CodeComponentDuplicate},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := ParseSurfaceContribution(pageAndTreeContributionJSON(t, tc.mutate)); !ContributionErrorIs(err, tc.code) {
				t.Fatalf("error = %v, want %s", err, tc.code)
			}
		})
	}
}

func installedPageAndTreePlugin(t *testing.T, enabled bool) InstalledPlugin {
	t.Helper()
	contribution, err := ParseSurfaceContribution(pageAndTreeContributionJSON(t, nil))
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "dashboard"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "dashboard", "index.html"), []byte("<!doctype html><title>Songs</title>"), 0o600); err != nil {
		t.Fatal(err)
	}
	return InstalledPlugin{
		Name: "songs-demo", Version: "0.1.0", InstallDir: dir,
		WorkspaceSurfaces: contribution, ComponentFingerprint: "abc123",
		Generation: 4, Enabled: enabled,
	}
}

// The page registers as it does alone: one full-page surface that grants the
// declared reads and nothing else. The tree still registers nothing.
func TestAPageBesideAFileTreeRegistersOnlyThePage(t *testing.T) {
	registry := workspacesurface.NewRegistry()
	lifecycle := NewSurfaceLifecycle(registry, nil)
	installed := installedPageAndTreePlugin(t, true)
	if err := lifecycle.RegisterInstalled(installed); err != nil {
		t.Fatalf("register: %v", err)
	}
	surfaces := registry.Surfaces()
	if len(surfaces) != 1 {
		t.Fatalf("surfaces = %+v", surfaces)
	}
	surface, ok := registry.Surface(DashboardKey("songs-demo"))
	if !ok || !IsDashboardSurface(surface) || surface.Surface.Label != "Songs" || !surface.Available || surface.Owner.Generation != 4 ||
		!slices.Equal(surface.Surface.OperationIDs, []string{"home.projects.list", "home.sheet.rows"}) {
		t.Fatalf("registered page = %+v ok=%v", surface, ok)
	}
	binding, ok := registry.Binding(surface.Key)
	if !ok || binding.AssetRoot != installed.InstallDir || binding.EntryAsset != "dashboard/index.html" || len(binding.Operations) != 2 {
		t.Fatalf("binding = %+v ok=%v", binding, ok)
	}
	// A disabled plugin publishes the page without a binding, as alone.
	disabled := workspacesurface.NewRegistry()
	if err := NewSurfaceLifecycle(disabled, nil).RegisterInstalled(installedPageAndTreePlugin(t, false)); err != nil {
		t.Fatal(err)
	}
	off, ok := disabled.Surface(DashboardKey("songs-demo"))
	if !ok || off.Available || off.UnavailableCode != "plugin_disabled" {
		t.Fatalf("disabled page = %+v ok=%v", off, ok)
	}
	if _, ok := disabled.Binding(off.Key); ok {
		t.Fatal("a disabled plugin's page has a usable binding")
	}
}

// The page's files are browser code, so they are in the digest that an update
// asks again for, tree or no tree.
func TestAPageBesideAFileTreeHasItsFilesInTheDigest(t *testing.T) {
	installed := installedPageAndTreePlugin(t, true)
	descriptor := PluginDescriptor{InstallDir: installed.InstallDir, WorkspaceSurfaces: installed.WorkspaceSurfaces}
	before, err := resolvePluginAssetDigest(descriptor)
	if err != nil || before == "" {
		t.Fatalf("digest = %q, %v", before, err)
	}
	if err := os.WriteFile(filepath.Join(installed.InstallDir, "dashboard", "songs.js"), []byte("console.log(1)"), 0o600); err != nil {
		t.Fatal(err)
	}
	after, err := resolvePluginAssetDigest(descriptor)
	if err != nil || after == before {
		t.Fatalf("adding a page file did not change the digest: %q -> %q (%v)", before, after, err)
	}
}

// The install prompt says both, each in the words it has alone: the columns
// Ori draws on Files, and the tab with everything it reads.
func TestAPageBesideAFileTreeIsDisclosedAsBoth(t *testing.T) {
	contribution, err := ParseSurfaceContribution(pageAndTreeContributionJSON(t, nil))
	if err != nil {
		t.Fatal(err)
	}
	disclosure := BuildDashboardDisclosure(contribution)
	if disclosure == nil || disclosure.FileTree == nil || !disclosure.HasPage() || disclosure.Label != "Songs" || len(disclosure.Reads) != 2 ||
		disclosure.Reads[0].ID != "home.projects" || disclosure.Reads[1].ID != "home.sheet" ||
		!slices.Equal(disclosure.FileTree.Columns, []string{"Last saved", "Tempo", "Length", "Tracks"}) {
		t.Fatalf("disclosure = %+v", disclosure)
	}
	text := TrustReport{Name: "songs-demo", Dashboard: disclosure}.String()
	for _, want := range []string{
		"Adds columns to the Files tab on its Home: Last saved, Tempo, Length, Tracks",
		FileTreeDisclosureSummary,
		`Adds a full-page tab: "Songs"`,
		"Reads from the workspace it is opened in:",
		disclosure.Reads[0].Label, disclosure.Reads[1].Label,
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("trust text lacks %q:\n%s", want, text)
		}
	}
	// A tree alone still says nothing of a page, and a page alone nothing of a tree.
	tree, err := ParseSurfaceContribution(treeContributionJSON(t, nil))
	if err != nil {
		t.Fatal(err)
	}
	if alone := BuildDashboardDisclosure(tree); alone.HasPage() ||
		strings.Contains(TrustReport{Dashboard: alone}.String(), "full-page tab") {
		t.Fatalf("tree-only disclosure = %+v", alone)
	}
	page, err := ParseSurfaceContribution(dashboardOnlyManifest(nil))
	if err != nil {
		t.Fatal(err)
	}
	if alone := BuildDashboardDisclosure(page); !alone.HasPage() || alone.FileTree != nil ||
		strings.Contains(TrustReport{Dashboard: alone}.String(), "Files tab") {
		t.Fatalf("page-only disclosure = %+v", alone)
	}
	var none *DashboardDisclosure
	if none.HasPage() {
		t.Fatal("no disclosure is not a page")
	}
}
