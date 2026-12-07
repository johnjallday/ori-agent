package plugin

import (
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// treeColumns is the music plugin's proposed declaration: Ori's last_saved and
// the shelf's three numbers, newest save first.
func treeColumns() map[string]any {
	return map[string]any{
		"columns": []any{
			map[string]any{"id": "last_saved", "label": "Last saved"},
			map[string]any{"id": "tempo_bpm", "label": "Tempo"},
			map[string]any{"id": "length_seconds", "label": "Length"},
			map[string]any{"id": "track_count", "label": "Tracks"},
		},
		"sort": map[string]any{"column": "last_saved", "direction": "desc"},
	}
}

// treeSheet is a Home sheet shaped like the music plugin's: the details group's
// numbers and flag, and the names group's lists.
func treeSheet() map[string]any {
	return map[string]any{"schema_version": 1, "columns": []any{
		map[string]any{"id": "tempo_bpm", "type": "number", "limits": map[string]any{"min": 1, "max": 960}, "consent_group": "details"},
		map[string]any{"id": "tempo_varies", "type": "flag", "consent_group": "details"},
		map[string]any{"id": "length_seconds", "type": "number", "limits": map[string]any{"min": 0, "max": 360000}, "consent_group": "details"},
		map[string]any{"id": "track_count", "type": "integer", "limits": map[string]any{"min": 0, "max": 10000}, "consent_group": "details"},
		map[string]any{"id": "key_number", "type": "number", "limits": map[string]any{"min": 0, "max": 11}, "consent_group": "details"},
		map[string]any{"id": "track_names", "type": "text_list", "limits": map[string]any{"max_items": 128, "max_chars": 80}, "consent_group": "names"},
	}}
}

// treeContributionJSON is a Home package with a sheet and a declared tree that
// requires only the tree feature, not plugin_dashboard_v1.
func treeContributionJSON(t *testing.T, mutate func(root, home, dashboard map[string]any)) []byte {
	t.Helper()
	return projectCardContributionJSON(t, func(root, home, _ map[string]any) {
		root["requires_host_features"] = append(root["requires_host_features"].([]any), HostFeatureHomeSheetV1, HostFeaturePluginDashboardTreeV1)
		home["project_sheet"] = treeSheet()
		dashboard := map[string]any{"file_tree": treeColumns()}
		root["dashboard"] = dashboard
		if mutate != nil {
			mutate(root, home, dashboard)
		}
	})
}

func fileTreeOf(dashboard map[string]any) map[string]any {
	return dashboard["file_tree"].(map[string]any)
}

func TestFileTreeParsesWithItsOwnFeatureAlone(t *testing.T) {
	contribution, err := ParseSurfaceContribution(treeContributionJSON(t, nil))
	if err != nil {
		t.Fatalf("tree manifest refused: %v", err)
	}
	if slices.Contains(contribution.RequiresHostFeatures, HostFeaturePluginDashboardV1) {
		t.Fatal("the fixture should not need plugin_dashboard_v1")
	}
	tree := contribution.Dashboard.FileTree
	if !contribution.Dashboard.HasFileTree() || contribution.Dashboard.HasPage() || !slices.Equal(tree.Labels(), []string{"Last saved", "Tempo", "Length", "Tracks"}) ||
		tree.Sort == nil || tree.Sort.Column != TreeColumnLastSaved || tree.Sort.Direction != TreeSortDescending {
		t.Fatalf("tree = %+v", tree)
	}
	public, err := json.Marshal(contribution.Public().Dashboard)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(public), "label\":\"\"") || strings.Contains(string(public), "entry_asset") ||
		!strings.Contains(string(public), `"file_tree":{"columns":[{"id":"last_saved","label":"Last saved"}`) {
		t.Fatalf("public projection = %s", public)
	}
	// Requiring both dashboard features stays allowed.
	both := treeContributionJSON(t, func(root, _, _ map[string]any) {
		root["requires_host_features"] = append(root["requires_host_features"].([]any), HostFeaturePluginDashboardV1)
	})
	if _, err := ParseSurfaceContribution(both); err != nil {
		t.Fatalf("a tree that also requires plugin_dashboard_v1: %v", err)
	}
	// Without a sort the tree opens in name order.
	unsorted := treeContributionJSON(t, func(_, _, dashboard map[string]any) { delete(fileTreeOf(dashboard), "sort") })
	if parsed, err := ParseSurfaceContribution(unsorted); err != nil || parsed.Dashboard.FileTree.Sort != nil {
		t.Fatalf("unsorted tree = %+v, %v", parsed, err)
	}
}

// R4: an Ori without the feature refuses the whole manifest, before the strict
// decode could call file_tree an unknown field.
func TestFileTreeRequiresItsHostFeature(t *testing.T) {
	missing := treeContributionJSON(t, func(root, _, _ map[string]any) {
		root["requires_host_features"] = slices.DeleteFunc(root["requires_host_features"].([]any), func(feature any) bool {
			return feature == HostFeaturePluginDashboardTreeV1
		})
	})
	if _, err := ParseSurfaceContribution(missing); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("tree without plugin_dashboard_tree_v1 = %v", err)
	}
	// plugin_dashboard_v1 alone does not cover a tree.
	pageFeature := treeContributionJSON(t, func(root, _, _ map[string]any) {
		features := slices.DeleteFunc(root["requires_host_features"].([]any), func(feature any) bool {
			return feature == HostFeaturePluginDashboardTreeV1
		})
		root["requires_host_features"] = append(features, HostFeaturePluginDashboardV1)
	})
	if _, err := ParseSurfaceContribution(pageFeature); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("tree with only plugin_dashboard_v1 = %v", err)
	}
	older := slices.DeleteFunc(HostFeatures(), func(feature string) bool { return feature == HostFeaturePluginDashboardTreeV1 })
	if err := requiredFeaturesKnown(treeContributionJSON(t, nil), older); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("an older host's pre-check = %v", err)
	}
	contribution, err := ParseSurfaceContribution(treeContributionJSON(t, nil))
	if err != nil {
		t.Fatal(err)
	}
	if err := contribution.ValidateForHost(SurfaceProtocolVersion, older); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("an older host accepted a tree: %v", err)
	}
	if !slices.Contains(HostFeatures(), HostFeaturePluginDashboardTreeV1) {
		t.Fatal("the tree feature is not advertised")
	}
}

// R3, as it stands since a page may sit beside a tree: a tree with page fields
// that make no page is malformed, whichever field it set. It is refused as
// contribution_invalid, with or without the pair's feature, so a tree is never
// quietly read as a tree alone and a release resolver never steps down from it
// as a release that only needs a newer host. A whole page beside the tree is
// the pair: TestAPageBesideAFileTreeRequiresAllThreeFeatures.
func TestFileTreeWithPageFieldsThatMakeNoPageIsRefused(t *testing.T) {
	for name, field := range map[string]func(map[string]any){
		"label":       func(d map[string]any) { d["label"] = "Songs" },
		"entry asset": func(d map[string]any) { d["entry_asset"] = "dashboard/index.html" },
		"data groups": func(d map[string]any) { d["reads"] = []any{"home.projects"} },
		"operations":  func(d map[string]any) { d["service_id"] = "svc"; d["operations"] = []any{"op"} },
		"hosts":       func(d map[string]any) { d["hosts"] = []any{map[string]any{"host": "example.com", "reason": "x"}} },
		"keys": func(d map[string]any) {
			d["hosts"] = []any{map[string]any{"host": "example.com", "reason": "x"}}
			d["keys"] = []any{map[string]any{"id": "k", "label": "Key", "host": "example.com", "header": "x-key"}}
		},
	} {
		t.Run(name, func(t *testing.T) {
			manifest := treeContributionJSON(t, func(_, _, dashboard map[string]any) { field(dashboard) })
			if _, err := ParseSurfaceContribution(manifest); !ContributionErrorIs(err, CodeContributionInvalid) {
				t.Fatalf("without the pair's feature: error = %v", err)
			}
			// Requiring every dashboard feature does not make half a page a page.
			manifest = treeContributionJSON(t, func(root, _, dashboard map[string]any) {
				field(dashboard)
				root["requires_host_features"] = append(root["requires_host_features"].([]any),
					HostFeaturePluginDashboardV1, HostFeaturePluginDashboardHostsV1,
					HostFeaturePluginDashboardKeysV1, HostFeaturePluginDashboardPageAndTreeV1)
			})
			// The page's own checks refuse it then, each for what is missing;
			// none of them is the code a resolver steps down from.
			if _, err := ParseSurfaceContribution(manifest); err == nil || ContributionErrorIs(err, CodeHostFeatureUnsupported) {
				t.Fatalf("with the pair's feature: error = %v", err)
			}
		})
	}
}

// R2: a column is last_saved or a details column of the Home's own sheet that
// the shelf shows as a number. Nothing else installs.
func TestFileTreeColumnsAreRefusedUnlessOriShowsThem(t *testing.T) {
	column := func(id, label string) func(_, _, dashboard map[string]any) {
		return func(_, _, dashboard map[string]any) {
			tree := fileTreeOf(dashboard)
			tree["columns"] = append(tree["columns"].([]any), map[string]any{"id": id, "label": label})
		}
	}
	cases := map[string]struct {
		mutate func(root, home, dashboard map[string]any)
		code   ContributionErrorCode
	}{
		"unknown column":            {column("stage", "Stage"), CodeComponentUnknown},
		"flag written inside Tempo": {column("tempo_varies", "Varies"), CodeComponentUnknown},
		"names group":               {column("track_names", "Track names"), CodeComponentUnknown},
		"a number Ori keeps nothing for": {column("key_number", "Key"),
			CodeComponentUnknown},
		"listed twice": {column("tempo_bpm", "Tempo again"), CodeComponentDuplicate},
		"empty heading": {func(_, _, dashboard map[string]any) {
			fileTreeOf(dashboard)["columns"].([]any)[0].(map[string]any)["label"] = ""
		}, CodeContributionInvalid},
		"long heading": {func(_, _, dashboard map[string]any) {
			fileTreeOf(dashboard)["columns"].([]any)[0].(map[string]any)["label"] = strings.Repeat("x", 33)
		}, CodeContributionInvalid},
		"no columns": {func(_, _, dashboard map[string]any) {
			fileTreeOf(dashboard)["columns"] = []any{}
			delete(fileTreeOf(dashboard), "sort")
		}, CodeContributionInvalid},
		"nine columns": {func(_, _, dashboard map[string]any) {
			columns := fileTreeOf(dashboard)["columns"].([]any)
			for _, id := range []string{"a", "b", "c", "d", "e"} {
				columns = append(columns, map[string]any{"id": id, "label": id})
			}
			fileTreeOf(dashboard)["columns"] = columns
		}, CodeContributionInvalid},
		"a Home with no sheet": {func(root, home, _ map[string]any) {
			delete(home, "project_sheet")
		}, CodeComponentUnknown},
		"no Home at all": {func(root, _, _ map[string]any) {
			delete(root, "assistant_program_homes")
			root["requires_host_features"] = []any{HostFeaturePluginDashboardTreeV1}
		}, CodeContributionInvalid},
		"sorted by another column": {func(_, _, dashboard map[string]any) {
			fileTreeOf(dashboard)["sort"] = map[string]any{"column": "stage", "direction": "asc"}
		}, CodeComponentUnknown},
		"sorted sideways": {func(_, _, dashboard map[string]any) {
			fileTreeOf(dashboard)["sort"] = map[string]any{"column": "tempo_bpm", "direction": "up"}
		}, CodeContributionInvalid},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := ParseSurfaceContribution(treeContributionJSON(t, tc.mutate)); !ContributionErrorIs(err, tc.code) {
				t.Fatalf("error = %v, want %s", err, tc.code)
			}
		})
	}
	// Ori's own column needs no sheet.
	lastSavedOnly := treeContributionJSON(t, func(_, home, dashboard map[string]any) {
		delete(home, "project_sheet")
		fileTreeOf(dashboard)["columns"] = []any{map[string]any{"id": "last_saved", "label": "Last saved"}}
	})
	if _, err := ParseSurfaceContribution(lastSavedOnly); err != nil {
		t.Fatalf("a last_saved-only tree: %v", err)
	}
}

// A tree registers no workspace surface and has no files: there is no tab,
// frame or session, whether the plugin is on or off.
func TestFileTreeRegistersNothingAndHasNoFiles(t *testing.T) {
	contribution, err := ParseSurfaceContribution(treeContributionJSON(t, nil))
	if err != nil {
		t.Fatal(err)
	}
	for _, enabled := range []bool{true, false} {
		registry := workspacesurface.NewRegistry()
		lifecycle := NewSurfaceLifecycle(registry, nil)
		installed := InstalledPlugin{Name: "tree-demo", Version: "0.1.0", InstallDir: t.TempDir(),
			WorkspaceSurfaces: contribution, ComponentFingerprint: "abc", Generation: 2, Enabled: enabled}
		if err := lifecycle.RegisterInstalled(installed); err != nil {
			t.Fatalf("register: %v", err)
		}
		if _, ok := registry.Surface(DashboardKey("tree-demo")); ok {
			t.Fatalf("a tree registered a surface (enabled=%v)", enabled)
		}
	}
	descriptor := PluginDescriptor{InstallDir: t.TempDir(), WorkspaceSurfaces: contribution}
	if _, err := resolvePluginAssetDigest(descriptor); err != nil {
		t.Fatalf("digest of a tree-only plugin: %v", err)
	}
}

// The guide's example validates and loads the way install does, as a
// content-only Home package the reviewed Home upgrade can update, and
// registers no surface.
func TestFileTreeExamplePluginValidates(t *testing.T) {
	root, err := filepath.Abs(filepath.Join("..", "..", "examples", "plugins", "file-tree-demo"))
	if err != nil {
		t.Fatal(err)
	}
	descriptor, err := Load(root, "", "")
	if err != nil {
		t.Fatalf("validate example: %v", err)
	}
	if err := prepareTrustedBlueprints(&descriptor); err != nil {
		t.Fatalf("resolve example: %v", err)
	}
	contribution := descriptor.WorkspaceSurfaces
	if contribution == nil || !contribution.Dashboard.HasFileTree() || contribution.Dashboard.HasPage() || len(contribution.Services) != 0 ||
		len(contribution.Capabilities) != 0 || len(contribution.AssistantProgramHomes) != 1 || len(descriptor.ResolvedBlueprints) != 0 {
		t.Fatalf("example components = %+v", descriptor)
	}
	if got := contribution.Dashboard.FileTree.Labels(); !slices.Equal(got, []string{"Last saved", "Tempo", "Length", "Tracks"}) {
		t.Fatalf("example columns = %v", got)
	}
	if slices.Contains(contribution.RequiresHostFeatures, HostFeaturePluginDashboardV1) ||
		!slices.Contains(contribution.RequiresHostFeatures, HostFeaturePluginDashboardTreeV1) {
		t.Fatalf("example features = %v", contribution.RequiresHostFeatures)
	}
	registry := workspacesurface.NewRegistry()
	installed := InstalledPlugin{Name: descriptor.Name, Version: descriptor.Version, InstallDir: root,
		WorkspaceSurfaces: contribution, ComponentFingerprint: "abc", Generation: 1, Enabled: true}
	if err := NewSurfaceLifecycle(registry, nil).RegisterInstalled(installed); err != nil {
		t.Fatal(err)
	}
	if surfaces := registry.Surfaces(); len(surfaces) != 0 {
		t.Fatalf("the example registered surfaces: %+v", surfaces)
	}
}

// R6: the install prompt and the plugin's row say it adds columns to Files,
// with their headings, and nothing of a page.
func TestFileTreeDisclosureNamesTheColumnsOnly(t *testing.T) {
	contribution, err := ParseSurfaceContribution(treeContributionJSON(t, nil))
	if err != nil {
		t.Fatal(err)
	}
	disclosure := BuildDashboardDisclosure(contribution)
	if disclosure == nil || disclosure.FileTree == nil || disclosure.Label != "" || len(disclosure.Reads) != 0 ||
		!slices.Equal(disclosure.FileTree.Columns, []string{"Last saved", "Tempo", "Length", "Tracks"}) {
		t.Fatalf("disclosure = %+v", disclosure)
	}
	text := TrustReport{Name: "tree-demo", Dashboard: disclosure}.String()
	if !strings.Contains(text, "Adds columns to the Files tab on its Home: Last saved, Tempo, Length, Tracks") ||
		!strings.Contains(text, FileTreeDisclosureSummary) || strings.Contains(text, "full-page tab") {
		t.Fatalf("trust text = %s", text)
	}
	// A page's disclosure carries no tree.
	page, err := ParseSurfaceContribution(dashboardOnlyManifest(nil))
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ := json.Marshal(BuildDashboardDisclosure(page))
	if strings.Contains(string(encoded), "FileTree") {
		t.Fatalf("page disclosure = %s", encoded)
	}
}
