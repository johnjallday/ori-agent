package plugin

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

// plainSongTemplate is the music package's own team as the plain-song-team
// contract declares it (independent-program-homes.md §3.6).
func plainSongTemplate(t *testing.T, mutate func(template map[string]any)) string {
	t.Helper()
	template := map[string]any{
		"name":             "Song from another app",
		"description":      "A song made in an app with no plugin of its own.",
		"behavior_profile": "general",
		"assistant_project": map[string]any{
			"schema_version": 1, "version": 1, "id": "plain-song-team",
			"home": map[string]any{
				"provider_plugin_id": "music-project-management", "program_id": "music-producer-assistant",
				"home_schema_version": 1, "min_home_version": 1, "max_home_version": 1,
			},
			"roles": []any{map[string]any{
				"id": "song-assistant", "label": "Song Assistant", "required": true, "primary": true, "role": "orchestrator",
				"system_prompt": "Work with this one song's notes, tasks, tags and files. You cannot see inside the project or control its app.",
			}},
		},
		"project_connection": map[string]any{
			"schema_version": 1, "supported_modes": []any{"existing_project"},
			"attach_existing": map[string]any{"entry_extensions": []any{".als", ".flp", ".logicx", ".ptx"}},
		},
		"group_requirement": map[string]any{
			"schema_version": 2, "policy": "required", "assistant_project_id": "plain-song-team", "missing_home": "existing_only",
		},
	}
	if mutate != nil {
		mutate(template)
	}
	data, err := json.Marshal(template)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func ownTeamDescriptor(t *testing.T, features []string, templates ...string) PluginDescriptor {
	t.Helper()
	contribution, err := ParseSurfaceContribution(independentHomeContributionJSON(t))
	if err != nil {
		t.Fatal(err)
	}
	contribution.RequiresHostFeatures = features
	root := t.TempDir()
	for index, template := range templates {
		id := "plain-song"
		if index > 0 {
			id += "-" + string(rune('a'+index))
		}
		writeFile(t, filepath.Join(root, "blueprints", id, "template.json"), template)
		writeFile(t, filepath.Join(root, "blueprints", id, "workspace", "README.md"), "# Song\n")
		contribution.Blueprints = append(contribution.Blueprints, ContributedBlueprint{
			ID: id, Version: 1, Manifest: "blueprints/" + id + "/template.json", Skeleton: "blueprints/" + id + "/workspace",
		})
	}
	return PluginDescriptor{Name: "music-project-management", Version: "0.14.0", InstallDir: root, WorkspaceSurfaces: contribution}
}

var ownTeamFeatures = []string{HostFeatureIndependentProgramHomesV1, HostFeatureTemplateGroupRequirementsV1, HostFeatureHomeProjectTeamsV1}

func TestResolvePluginBlueprints_AcceptsABasePackagesOwnPlainTeam(t *testing.T) {
	resolved, err := ResolvePluginBlueprints(ownTeamDescriptor(t, ownTeamFeatures, plainSongTemplate(t, nil)))
	if err != nil {
		t.Fatalf("resolve: %v", err)
	}
	if len(resolved) != 1 || !IsOwnHomeTeam("music-project-management", resolved[0].Template) ||
		resolved[0].Template.AssistantProject.ID != "plain-song-team" {
		t.Fatalf("resolved = %+v", resolved)
	}
	if IsOwnHomeTeam("reaper-plugin", resolved[0].Template) {
		t.Fatal("another package's blueprint reads as the Base package's own team")
	}
}

// A host that knows the feature still refuses a package that ships its own
// team without requiring it, so an older host's refusal is never the only gate.
func TestResolvePluginBlueprints_OwnTeamRequiresTheFeature(t *testing.T) {
	without := []string{HostFeatureIndependentProgramHomesV1, HostFeatureTemplateGroupRequirementsV1}
	if _, err := ResolvePluginBlueprints(ownTeamDescriptor(t, without, plainSongTemplate(t, nil))); err == nil ||
		!strings.Contains(err.Error(), HostFeatureHomeProjectTeamsV1) {
		t.Fatalf("own team without %s: %v", HostFeatureHomeProjectTeamsV1, err)
	}
}

func TestResolvePluginBlueprints_OwnTeamRunsNothingAndJoinsAnExistingBase(t *testing.T) {
	cases := map[string]func(template map[string]any){
		"a Base the package does not declare": func(template map[string]any) {
			template["assistant_project"].(map[string]any)["home"].(map[string]any)["program_id"] = "another-base"
		},
		"a new project": func(template map[string]any) {
			template["project_connection"].(map[string]any)["supported_modes"] = []any{"existing_project", "new_project"}
		},
		"an offer to create a Base": func(template map[string]any) {
			requirement := template["group_requirement"].(map[string]any)
			requirement["missing_home"], requirement["default_home_name"] = "offer_create", "Music Production"
		},
		"tools": func(template map[string]any) {
			template["tools"] = map[string]any{"mcp_servers": []any{"filesystem"}}
		},
		"a standalone composition": func(template map[string]any) {
			template["standalone_composition"] = map[string]any{"schema_version": 2, "project_roles": []any{
				map[string]any{"role_id": "song-assistant", "system_prompt": "Work alone on this one song."},
			}}
		},
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := ResolvePluginBlueprints(ownTeamDescriptor(t, ownTeamFeatures, plainSongTemplate(t, mutate))); err == nil {
				t.Fatalf("own team with %s resolved", name)
			}
		})
	}
}

func TestResolvePluginBlueprints_OneOwnTeamPerBase(t *testing.T) {
	second := plainSongTemplate(t, func(template map[string]any) {
		template["assistant_project"].(map[string]any)["id"] = "other-song-team"
		template["group_requirement"].(map[string]any)["assistant_project_id"] = "other-song-team"
	})
	if _, err := ResolvePluginBlueprints(ownTeamDescriptor(t, ownTeamFeatures, plainSongTemplate(t, nil), second)); err == nil ||
		!strings.Contains(err.Error(), "at most one") {
		t.Fatalf("two own teams for one Base: %v", err)
	}
}
