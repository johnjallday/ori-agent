package projectlibrary

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Each song gets the team its file type names (plain-song-team, group 2).

const plainBlueprintID = "plugin:music-project-management:plain-song"

// songTeamBlueprint is one installed song team for the fixture's Base.
func songTeamBlueprint(scope Scope, pluginID, version, blueprintID, teamID, role string, extensions ...string) plugin.ResolvedBlueprint {
	return plugin.ResolvedBlueprint{ID: blueprintID, QualifiedID: "plugin:" + pluginID + ":" + blueprintID, Version: 1,
		Template: projecttemplates.Template{ID: "plugin:" + pluginID + ":" + blueprintID,
			PluginOwner: &workspace.PluginTemplateOwner{PluginID: pluginID, PluginVersion: version, BlueprintID: blueprintID, BlueprintVersion: 1},
			GroupRequirement: &projecttemplates.GroupRequirement{SchemaVersion: projecttemplates.SplitGroupRequirementSchemaVersion,
				Policy: projecttemplates.GroupPolicyRequired, AssistantProjectID: teamID, MissingHome: projecttemplates.MissingHomeExistingOnly},
			AssistantProject: &projecttemplates.AssistantProjectDeclaration{SchemaVersion: 1, Version: 1, ID: teamID,
				Home: projecttemplates.AssistantProjectHomeReference{ProviderPluginID: scope.ProviderID,
					ProgramID: scope.ProgramID, HomeSchemaVersion: 1, MinHomeVersion: 1, MaxHomeVersion: 1},
				Roles: []projecttemplates.AssistantProjectRole{{ID: teamID + "-role", Label: role, Required: true, Primary: true}}},
			ProjectConnection: &projecttemplates.ProjectConnectionDeclaration{SchemaVersion: 1,
				SupportedModes: []projecttemplates.ProjectConnectionMode{projecttemplates.ProjectConnectionExistingProject},
				AttachExisting: &projecttemplates.AttachExistingDeclaration{EntryExtensions: extensions}}}}
}

// withSongTeams returns the fixture's plugins with the Base's own plain team
// added (and, with extra, other packages' teams), the Base declaration
// allowing each, and the Home pinned to that declaration, as the reviewed Base
// update leaves it. keepReaper false leaves REAPER's plugin out.
func withSongTeams(t *testing.T, file *workspace.FileStore, scope Scope, installed activationPlugins, keepReaper bool, extra ...plugin.InstalledPlugin) activationPlugins {
	t.Helper()
	music := installed[0]
	surfaces := *music.WorkspaceSurfaces
	home := projecttemplates.CloneAssistantProgramHome(surfaces.AssistantProgramHomes[0])
	allow := func(pluginID, blueprintID, teamID string) {
		home.AllowedProjectAttachments = append(home.AllowedProjectAttachments, projecttemplates.AssistantProgramAllowedProjectAttachment{
			ProviderPluginID: pluginID, BlueprintID: blueprintID, ProjectTeamID: teamID,
			ProjectTeamSchemaVersion: 1, MinProjectTeamVersion: 1, MaxProjectTeamVersion: 1})
	}
	allow(scope.ProviderID, "plain-song", "plain-song-team")
	for _, other := range extra {
		for _, blueprint := range other.ResolvedBlueprints {
			allow(other.Name, blueprint.ID, blueprint.Template.AssistantProject.ID)
		}
	}
	surfaces.AssistantProgramHomes = []projecttemplates.AssistantProgramHome{home}
	surfaces.RequiresHostFeatures = append(slices.Clone(surfaces.RequiresHostFeatures), plugin.HostFeatureHomeProjectTeamsV1)
	music.WorkspaceSurfaces = &surfaces
	music.ResolvedBlueprints = []plugin.ResolvedBlueprint{songTeamBlueprint(scope, scope.ProviderID, music.Version,
		"plain-song", "plain-song-team", "Song Assistant", ".als", ".flp", ".logicx", ".ptx")}
	if err := file.Update(scope.HomeID, func(ws *workspace.Workspace) error {
		state := ws.GetAssistantProgramState()
		state.HomeProvider.DeclarationDigest = projecttemplates.AssistantProgramHomeDigest(home)
		ws.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	plugins := activationPlugins{music}
	if keepReaper {
		plugins = append(plugins, installed[1])
	}
	return append(plugins, extra...)
}

// observeFolder adds one scanned song in a folder under the fixture's root.
func observeFolder(t *testing.T, a *ActivationInspector, scope Scope, id, folder, format string, alternates ...string) {
	t.Helper()
	info, err := os.Lstat(folder)
	if err != nil {
		t.Fatal(err)
	}
	identity, err := DirectoryIdentity(info)
	if err != nil {
		t.Fatal(err)
	}
	doc, err := a.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	root := doc.Roots[0]
	if _, _, err := a.library.mutate(scope, doc.Revision, operation{key: id, action: "fixture_scan", digest: id}, func(current *Document) (string, error) {
		finished := a.library.now().UTC()
		current.Scans = append(current.Scans, Scan{ID: id, RootID: root.ID, RootRevision: root.Revision,
			RootDigest: strings.Repeat("c", 64), ResultDigest: strings.Repeat("d", 64),
			Status: "complete", StartedAt: finished, FinishedAt: &finished})
		current.Entries = append(current.Entries, Entry{ID: id, Revision: 1,
			Observations: []Observation{{RootID: root.ID, RelativeFolder: filepath.Base(folder),
				FileIdentity: identity, Format: format, Availability: "available",
				Alternates: alternates, ScanID: id, ScannedAt: finished}}})
		return id, nil
	}); err != nil {
		t.Fatal(err)
	}
}

// logicProject makes a Logic project: a folder named <song>.logicx with a file
// inside that Ori must never read.
func logicProject(t *testing.T, folder, name string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(folder, name, "Alternatives"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(folder, name, "Alternatives", "ProjectData"), []byte("never read"), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestSongTeams_EachSongGetsTheTeamItsFileTypeNames(t *testing.T) {
	a, scope, roots, file, tree, installed := activationFixture(t)
	both := NewActivationInspector(a.library, roots, withSongTeams(t, file, scope, installed, true), file)

	reaper, err := both.Eligibility(t.Context(), scope, "single")
	if err != nil || reaper.State != "review_available" || reaper.BlueprintID != "plugin:reaper-plugin:reaper-song" ||
		!slices.Equal(reaper.ProjectRoleLabels, []string{"REAPER Assistant"}) || reaper.ProjectFile != "Song.rpp" {
		t.Fatalf("a REAPER song in a Base with both teams: %+v %v", reaper, err)
	}
	live, err := both.Eligibility(t.Context(), scope, "unsupported")
	if err != nil || live.State != "review_available" || live.BlueprintID != plainBlueprintID ||
		!slices.Equal(live.ProjectRoleLabels, []string{"Song Assistant"}) || live.ProjectFile != "Arrangement.als" {
		t.Fatalf("an Ableton set in a Base with both teams: %+v %v", live, err)
	}

	teams := CompatibleProjectTeams(both.installedList(t), stateOwner(t, file, scope), scope)
	if len(teams) != 2 {
		t.Fatalf("teams: %+v", teams)
	}
	// The Base-level team (its stored agreement, its sheet fill) stays REAPER's.
	if team, ok := CompatibleProjectTeam(both.installedList(t), stateOwner(t, file, scope), scope); !ok || team.PluginID != "reaper-plugin" {
		t.Fatalf("the Base's app team: %+v %v", team, ok)
	}
	if team, ambiguous, ok := ProjectTeamForFormat(teams, "logic"); !ok || ambiguous || team.BlueprintID != "plain-song" {
		t.Fatalf("logic team: %+v %v %v", team, ambiguous, ok)
	}
	_ = tree
}

func TestSongTeams_ALogicProjectFolderGoesOnTheMapBoundByIdentity(t *testing.T) {
	a, scope, roots, file, tree, installed := activationFixture(t)
	both := NewActivationInspector(a.library, roots, withSongTeams(t, file, scope, installed, true), file)
	folder := filepath.Join(tree.root, "Night")
	logicProject(t, folder, "Night.logicx")
	observeFolder(t, both, scope, "night", folder, "logic", "Night.logicx")

	got, err := both.Eligibility(t.Context(), scope, "night")
	if err != nil || got.State != "review_available" || got.BlueprintID != plainBlueprintID ||
		!slices.Equal(got.ProjectFiles, []string{"Night.logicx"}) || got.ProjectFile != "Night.logicx" {
		t.Fatalf("a Logic project in its own folder: %+v %v", got, err)
	}
	commits := 0
	service := NewActivationService(both, func(resolver projectconnection.SelectionResolver) ActivationCreator {
		return &activationCreatorTest{store: file, resolver: resolver, homeID: scope.HomeID, commits: &commits,
			folder: "Night", entry: "Night.logicx"}
	})
	doc, err := both.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	review, err := service.Review(t.Context(), scope, "night", doc.Revision, "", "Night")
	if err != nil || review.ProjectFile != "Night.logicx" || review.BlueprintID != plainBlueprintID {
		t.Fatalf("review: %+v %v", review, err)
	}
	// The folder replaced by another of the same name is not the reviewed one.
	// (The old one leaves the folder: two side by side would be two songs.)
	if err := os.Rename(filepath.Join(folder, "Night.logicx"), filepath.Join(tree.root, "Night-old.logicx")); err != nil {
		t.Fatal(err)
	}
	logicProject(t, folder, "Night.logicx")
	if _, err := service.Commit(t.Context(), scope, "night", review.Token, "commit-night"); err == nil || commits != 0 {
		t.Fatalf("a replaced project folder was committed: commits=%d err=%v", commits, err)
	}
	// A fresh review binds the folder now there, and goes on the map.
	doc, err = both.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	review, err = service.Review(t.Context(), scope, "night", doc.Revision, "", "Night")
	if err != nil {
		t.Fatalf("fresh review: %v", err)
	}
	result, err := service.Commit(t.Context(), scope, "night", review.Token, "commit-night-2")
	if err != nil || result.WorkspaceID == "" || commits != 1 {
		t.Fatalf("a Logic project went on the map: %+v commits=%d err=%v", result, commits, err)
	}
}

func TestSongTeams_RefusesALinkedOrPlainFolderAsAProject(t *testing.T) {
	a, scope, roots, file, tree, installed := activationFixture(t)
	both := NewActivationInspector(a.library, roots, withSongTeams(t, file, scope, installed, true), file)
	linked := filepath.Join(tree.root, "Linked")
	logicProject(t, tree.root, "Elsewhere.logicx")
	if err := os.MkdirAll(linked, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(tree.root, "Elsewhere.logicx"), filepath.Join(linked, "Song.logicx")); err != nil {
		t.Fatal(err)
	}
	observeFolder(t, both, scope, "linked", linked, "logic", "Song.logicx")
	if got, err := both.Eligibility(t.Context(), scope, "linked"); err != nil || got.State == "review_available" {
		t.Fatalf("a linked project folder was offered: %+v %v", got, err)
	}
	// A folder named like an Ableton set is not a project: .als is not a project
	// folder in the host table.
	plain := filepath.Join(tree.root, "Plain")
	if err := os.MkdirAll(filepath.Join(plain, "Set.als"), 0o750); err != nil {
		t.Fatal(err)
	}
	observeFolder(t, both, scope, "plain", plain, "ableton", "Set.als")
	if got, err := both.Eligibility(t.Context(), scope, "plain"); err != nil || got.State == "review_available" {
		t.Fatalf("a plain folder was offered as a project: %+v %v", got, err)
	}
}

func TestSongTeams_LogicProjectsSideBySideAreNotPutOnTheMap(t *testing.T) {
	a, scope, roots, file, tree, installed := activationFixture(t)
	both := NewActivationInspector(a.library, roots, withSongTeams(t, file, scope, installed, true), file)
	folder := filepath.Join(tree.root, "Sessions")
	logicProject(t, folder, "A.logicx")
	logicProject(t, folder, "B.logicx")
	observeFolder(t, both, scope, "sessions", folder, "logic", "A.logicx", "B.logicx")
	got, err := both.Eligibility(t.Context(), scope, "sessions")
	if err != nil || got.State != "projects_side_by_side" || !strings.Contains(got.Reason, "2 Logic Pro projects side by side") ||
		len(got.ProjectFiles) != 0 {
		t.Fatalf("side by side: %+v %v", got, err)
	}
	service := NewActivationService(both, func(resolver projectconnection.SelectionResolver) ActivationCreator {
		return &activationCreatorTest{store: file, resolver: resolver, homeID: scope.HomeID}
	})
	doc, _ := both.library.Read(scope)
	if _, err := service.Review(t.Context(), scope, "sessions", doc.Revision, "A.logicx", "A"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("a side-by-side project was reviewed: %v", err)
	}
	// Several Ableton sets in one folder stay one song (PRD 9.3).
	sets := filepath.Join(tree.root, "Sets")
	if err := os.MkdirAll(sets, 0o750); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"One.als", "Two.als"} {
		if err := os.WriteFile(filepath.Join(sets, name), []byte("set"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	observeFolder(t, both, scope, "sets", sets, "ableton", "One.als", "Two.als")
	if got, err := both.Eligibility(t.Context(), scope, "sets"); err != nil || got.State != "review_available" || len(got.ProjectFiles) != 2 {
		t.Fatalf("two Ableton sets: %+v %v", got, err)
	}
}

func TestSongTeams_AFileTypeTwoTeamsOpenHoldsOnlyThatSong(t *testing.T) {
	a, scope, roots, file, _, installed := activationFixture(t)
	other := plugin.InstalledPlugin{Name: "live-plugin", Version: "1.0.0", Enabled: true, ContentGeneration: 1,
		ComponentFingerprint: strings.Repeat("f", 64), WorkspaceSurfaces: &plugin.SurfaceContribution{
			Protocol: plugin.ProtocolRange{Min: 1, Max: 1}, RequiresHostFeatures: []string{plugin.HostFeatureIndependentProgramHomesV1}},
		ResolvedBlueprints: []plugin.ResolvedBlueprint{songTeamBlueprint(scope, "live-plugin", "1.0.0", "live-set", "live-set-team", "Live Assistant", ".als")}}
	three := NewActivationInspector(a.library, roots, withSongTeams(t, file, scope, installed, true, other), file)
	live, err := three.Eligibility(t.Context(), scope, "unsupported")
	if err != nil || live.State != "provider_ambiguous" || live.BlueprintID != "" || len(live.ProjectFiles) != 0 {
		t.Fatalf("a set two teams open: %+v %v", live, err)
	}
	if reaper, err := three.Eligibility(t.Context(), scope, "single"); err != nil || reaper.State != "review_available" ||
		reaper.BlueprintID != "plugin:reaper-plugin:reaper-song" {
		t.Fatalf("a REAPER song beside an ambiguous set: %+v %v", reaper, err)
	}
	// With two other packages' teams the Base-level team is none, as before.
	if _, ok := CompatibleProjectTeam(three.installedList(t), stateOwner(t, file, scope), scope); ok {
		t.Fatal("a Base-level team was picked between two app teams")
	}
}

func TestSongTeams_WithoutREAPERTheBasesOwnTeamTakesItsFormatsOnly(t *testing.T) {
	a, scope, roots, file, _, installed := activationFixture(t)
	plain := NewActivationInspector(a.library, roots, withSongTeams(t, file, scope, installed, false), file)
	reaper, err := plain.Eligibility(t.Context(), scope, "single")
	// One team: the answer names it whatever the song's format, as before (R15).
	if err != nil || reaper.State != "unsupported_format" || reaper.BlueprintID != plainBlueprintID {
		t.Fatalf("a REAPER song with only the plain team: %+v %v", reaper, err)
	}
	if live, err := plain.Eligibility(t.Context(), scope, "unsupported"); err != nil || live.State != "review_available" {
		t.Fatalf("an Ableton set with only the plain team: %+v %v", live, err)
	}
	if team, ok := CompatibleProjectTeam(plain.installedList(t), stateOwner(t, file, scope), scope); !ok || team.BlueprintID != "plain-song" {
		t.Fatalf("the only team is the Base-level team: %+v %v", team, ok)
	}
}

func (a *ActivationInspector) installedList(t *testing.T) []plugin.InstalledPlugin {
	t.Helper()
	installed, err := a.installed.List()
	if err != nil {
		t.Fatal(err)
	}
	return installed
}

func stateOwner(t *testing.T, file *workspace.FileStore, scope Scope) *workspace.AssistantProgramHomeOwner {
	t.Helper()
	home, err := file.Get(scope.HomeID)
	if err != nil {
		t.Fatal(err)
	}
	return home.GetAssistantProgramState().HomeProvider
}
