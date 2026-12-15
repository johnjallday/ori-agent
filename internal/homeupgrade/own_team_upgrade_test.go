package homeupgrade

import (
	"errors"
	"reflect"
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A Base on a release without its own team takes the release that adds one
// (plain-song-team R31 to R34): exactly one blueprint, the package's own team
// for that Base, and exactly one song attachment appended last that names it,
// with home_project_teams_v1. Every other blueprint or attachment change stays
// refused.

func ownTeamBlueprint(version string) plugin.ResolvedBlueprint {
	return plugin.ResolvedBlueprint{ID: "plain-song", QualifiedID: "plugin:" + testPlugin + ":plain-song", Version: 1,
		SkeletonDigest: "skeleton",
		Template: projecttemplates.Template{ID: "plugin:" + testPlugin + ":plain-song", Name: "Song from another app",
			PluginOwner: &workspace.PluginTemplateOwner{PluginID: testPlugin, PluginVersion: version, BlueprintID: "plain-song", BlueprintVersion: 1},
			GroupRequirement: &projecttemplates.GroupRequirement{SchemaVersion: projecttemplates.SplitGroupRequirementSchemaVersion,
				Policy: projecttemplates.GroupPolicyRequired, AssistantProjectID: "plain-song-team", MissingHome: projecttemplates.MissingHomeExistingOnly},
			AssistantProject: &projecttemplates.AssistantProjectDeclaration{SchemaVersion: 1, Version: 1, ID: "plain-song-team",
				Home: projecttemplates.AssistantProjectHomeReference{ProviderPluginID: testPlugin, ProgramID: testProgram,
					HomeSchemaVersion: 1, MinHomeVersion: 1, MaxHomeVersion: 1},
				Roles: []projecttemplates.AssistantProjectRole{{ID: "song-assistant", Label: "Song Assistant", Required: true, Primary: true}}},
			ProjectConnection: &projecttemplates.ProjectConnectionDeclaration{SchemaVersion: 1,
				SupportedModes: []projecttemplates.ProjectConnectionMode{projecttemplates.ProjectConnectionExistingProject},
				AttachExisting: &projecttemplates.AttachExistingDeclaration{EntryExtensions: []string{".als", ".flp", ".logicx", ".ptx"}}}}}
}

func ownTeamAttachment() projecttemplates.AssistantProgramAllowedProjectAttachment {
	return projecttemplates.AssistantProgramAllowedProjectAttachment{ProviderPluginID: testPlugin, BlueprintID: "plain-song",
		ProjectTeamID: "plain-song-team", ProjectTeamSchemaVersion: 1, MinProjectTeamVersion: 1, MaxProjectTeamVersion: 1}
}

// giveNextOwnTeam is music 0.14.0's change on the harness's newer release.
func giveNextOwnTeam(h *harness) {
	next := h.plugins.next.WorkspaceSurfaces
	next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureTemplateGroupRequirementsV1, plugin.HostFeatureHomeProjectTeamsV1)
	next.Blueprints = []plugin.ContributedBlueprint{{ID: "plain-song", Version: 1, Manifest: "blueprints/plain-song/template.json",
		Skeleton: "blueprints/plain-song/workspace"}}
	home := &next.AssistantProgramHomes[0]
	home.AllowedProjectAttachments = append(slices.Clone(home.AllowedProjectAttachments), ownTeamAttachment())
	team := ownTeamBlueprint(h.plugins.next.Version)
	h.plugins.next.ResolvedBlueprints = []plugin.ResolvedBlueprint{team}
	h.plugins.target.Inspection.Descriptor.ResolvedBlueprints = []plugin.ResolvedBlueprint{team}
}

func TestUpgradeAddsTheBasesOwnTeam(t *testing.T) {
	h := newHarness(t)
	giveNextOwnTeam(h)
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatalf("a release adding the Base's own team was refused: %v", err)
	}
	program := review.Plan.Programs[0]
	// The team's four file types each name an app now that the host table
	// lists FL Studio and Pro Tools songs (fl-studio-pro-tools-songs).
	want := &PlanProjectTeam{BlueprintID: "plain-song", RoleLabels: []string{"Song Assistant"},
		Apps: []string{"Ableton Live", "FL Studio", "Logic Pro", "Pro Tools"}}
	if !reflect.DeepEqual(program.AddsProjectTeam, want) {
		t.Fatalf("plan team = %+v, want %+v", program.AddsProjectTeam, want)
	}
	// The team is the only addition: no resource, card or sheet change.
	if len(program.AddsResourceAttachments) != 0 || program.AddsProjectCard || program.AddsProjectSheet || program.TagKinds != nil {
		t.Fatalf("plan program = %+v", program)
	}
	operation, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token)
	if err != nil || operation.Status != StatusSucceeded {
		t.Fatalf("commit = %#v, %v", operation, err)
	}
	// The Base and its linked song are on the new release; nothing was put
	// on the map and no agreement for the new team was made.
	state := h.homeState(t)
	if state.HomeProvider.PluginVersion != h.plugins.next.Version || state.StaffingConsentFor(testPlugin, "plain-song") != nil {
		t.Fatalf("Base after the update = %+v", state.HomeProvider)
	}
	if link, _ := h.childPins(t); link.PluginVersion != h.plugins.next.Version {
		t.Fatalf("the linked song was not moved: %+v", link)
	}
}

// A Base that never took the release with the tag kinds takes one that also
// adds its own team in a single review, as a Base on music 0.12.0 does with
// 0.14.0: the two classes are accepted together and the plan names both.
func TestUpgradeTakesTagKindsAndTheBasesOwnTeamTogether(t *testing.T) {
	h := newHarness(t)
	pinInstalledTags(t, h, musicTagsCard())
	giveNextKinds(h, musicTagKinds())
	giveNextOwnTeam(h)
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatalf("a release with tag kinds and the Base's own team was refused: %v", err)
	}
	program := review.Plan.Programs[0]
	if program.TagKinds == nil || !program.TagKinds.Added || len(program.TagKinds.Kinds) != 3 {
		t.Fatalf("plan kinds = %+v", program.TagKinds)
	}
	if program.AddsProjectTeam == nil || program.AddsProjectTeam.BlueprintID != "plain-song" {
		t.Fatalf("plan team = %+v", program.AddsProjectTeam)
	}
	operation, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token)
	if err != nil || operation.Status != StatusSucceeded {
		t.Fatalf("commit = %#v, %v", operation, err)
	}
	if state := h.homeState(t); state.HomeProvider.PluginVersion != h.plugins.next.Version {
		t.Fatalf("Base after the update = %+v", state.HomeProvider)
	}
}

func TestUpgradeRefusesEveryOtherTeamChange(t *testing.T) {
	cases := map[string]func(*harness){
		"without the feature": func(h *harness) {
			next := h.plugins.next.WorkspaceSurfaces
			next.RequiresHostFeatures = slices.DeleteFunc(next.RequiresHostFeatures,
				func(feature string) bool { return feature == plugin.HostFeatureHomeProjectTeamsV1 })
		},
		"a team the Base does not allow": func(h *harness) {
			home := &h.plugins.next.WorkspaceSurfaces.AssistantProgramHomes[0]
			home.AllowedProjectAttachments = home.AllowedProjectAttachments[:len(home.AllowedProjectAttachments)-1]
		},
		"an attachment for another blueprint": func(h *harness) {
			home := &h.plugins.next.WorkspaceSurfaces.AssistantProgramHomes[0]
			home.AllowedProjectAttachments[len(home.AllowedProjectAttachments)-1].BlueprintID = "other-song"
		},
		"an attachment for another provider": func(h *harness) {
			home := &h.plugins.next.WorkspaceSurfaces.AssistantProgramHomes[0]
			home.AllowedProjectAttachments[len(home.AllowedProjectAttachments)-1].ProviderPluginID = "reaper-plugin"
		},
		"a team for another Base": func(h *harness) {
			h.plugins.target.Inspection.Descriptor.ResolvedBlueprints[0].Template.AssistantProject.Home.ProgramID = "another-base"
		},
		"a second blueprint": func(h *harness) {
			second := ownTeamBlueprint(h.plugins.next.Version)
			second.ID = "second-song"
			descriptor := &h.plugins.target.Inspection.Descriptor
			descriptor.ResolvedBlueprints = append(descriptor.ResolvedBlueprints, second)
			next := h.plugins.next.WorkspaceSurfaces
			next.Blueprints = append(next.Blueprints, plugin.ContributedBlueprint{ID: "second-song", Version: 1})
		},
		"a capability": func(h *harness) {
			h.plugins.next.WorkspaceSurfaces.Blueprints[0].Capabilities = []string{"live-control"}
		},
		"an attachment with no team": func(h *harness) {
			h.plugins.target.Inspection.Descriptor.ResolvedBlueprints = nil
			h.plugins.next.WorkspaceSurfaces.Blueprints = nil
		},
		"a resource appended after it": func(h *harness) {
			home := &h.plugins.next.WorkspaceSurfaces.AssistantProgramHomes[0]
			home.AllowedProjectAttachments = append(home.AllowedProjectAttachments, projecttemplates.AssistantProgramAllowedProjectAttachment{
				ProviderPluginID: "reaper-plugin", BlueprintID: "studio", ProjectTeamID: "studio-team", ProjectTeamSchemaVersion: 1,
				MinProjectTeamVersion: 1, MaxProjectTeamVersion: 1, WorkspaceKind: workspace.AssistantWorkspaceKindResource,
				Label: "Studio", Description: "A studio."})
			next := h.plugins.next.WorkspaceSurfaces
			next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureResourceWorkspacesV1)
		},
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			giveNextOwnTeam(h)
			mutate(h)
			if _, err := h.service.Review(t.Context(), "local", testPlugin); !errors.Is(err, ErrNotGuidanceOnly) {
				t.Fatalf("review = %v, want not guidance only", err)
			}
		})
	}
}

// pinInstalledHome re-pins the Base and its song to the installed release's
// Base declaration as it now stands.
func pinInstalledHome(t *testing.T, h *harness) {
	t.Helper()
	h.from.DeclarationDigest = projecttemplates.AssistantProgramHomeDigest(h.plugins.installed.WorkspaceSurfaces.AssistantProgramHomes[0])
	pin := h.from
	if err := h.store.Update(h.homeID, func(home *workspace.Workspace) error {
		state := home.GetAssistantProgramState()
		state.HomeProvider = &pin
		home.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := h.store.Update(h.childID, func(child *workspace.Workspace) error {
		link := child.GetAssistantProjectLink()
		link.HomeProvider = &pin
		child.SetAssistantProjectLink(link)
		provenance := child.GetTemplateProvenance()
		provenance.GroupRequirement.HomeProvider = &pin
		child.SetTemplateProvenance(provenance)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// A later release that keeps the same team takes the ordinary guidance-only
// update: the team is no change.
func TestUpgradeKeepsAnUnchangedOwnTeam(t *testing.T) {
	h := newHarness(t)
	giveNextOwnTeam(h)
	installed := h.plugins.installed.WorkspaceSurfaces
	installed.RequiresHostFeatures = append(installed.RequiresHostFeatures, plugin.HostFeatureTemplateGroupRequirementsV1, plugin.HostFeatureHomeProjectTeamsV1)
	installed.Blueprints = slices.Clone(h.plugins.next.WorkspaceSurfaces.Blueprints)
	installedHome := &installed.AssistantProgramHomes[0]
	installedHome.AllowedProjectAttachments = append(slices.Clone(installedHome.AllowedProjectAttachments), ownTeamAttachment())
	h.plugins.installed.ResolvedBlueprints = []plugin.ResolvedBlueprint{ownTeamBlueprint(h.plugins.installed.Version)}
	pinInstalledHome(t, h)
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatalf("a guidance release keeping the team was refused: %v", err)
	}
	if review.Plan.Programs[0].AddsProjectTeam != nil {
		t.Fatalf("an unchanged team was listed as added: %+v", review.Plan.Programs[0].AddsProjectTeam)
	}
	// A changed team is not guidance.
	h.plugins.target.Inspection.Descriptor.ResolvedBlueprints[0].Template.AssistantProject.Roles[0].Label = "Other Assistant"
	if _, err := h.service.Review(t.Context(), "local", testPlugin); !errors.Is(err, ErrNotGuidanceOnly) {
		t.Fatalf("a changed team: %v", err)
	}
}
