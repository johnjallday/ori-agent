package homeupgrade

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// derivePlan inspects the installed package, the release the Plugins page would
// install, and every Home pinned to the package. It writes nothing.
func (s *Service) derivePlan(ctx context.Context, ownerID, pluginID string) (Plan, Target, error) {
	installed, err := s.installedRecord(pluginID)
	if err != nil {
		return Plan{}, Target{}, err
	}
	if installed.WorkspaceSurfaces == nil || len(installed.WorkspaceSurfaces.AssistantProgramHomes) == 0 {
		return Plan{}, Target{}, ErrNoHomes
	}
	homes, trashed, err := s.pinnedHomes(installed.Name)
	if err != nil {
		return Plan{}, Target{}, err
	}
	if len(homes) == 0 {
		return Plan{}, Target{}, ErrNoHomes
	}
	if len(homes) > maxHomes {
		return Plan{}, Target{}, ErrTooLarge
	}
	// The newest release this upgrade accepts, newest first: a release the
	// upgrade refuses (a wording change with a changed dashboard) is passed
	// over for an older one between, which moves the Base forward one review
	// at a time (tags-by-kind 2.1). Commit walks again; landing on another
	// release than the review's changes the plan digest, so it is stale.
	var refused error
	target, err := s.plugins.Target(ctx, installed, func(candidate Target) (bool, error) {
		_, err := guidanceOnlyPrograms(installed, candidate)
		switch {
		case err == nil:
			return true, nil
		case errors.Is(err, ErrNotGuidanceOnly):
			if refused == nil {
				refused = err
			}
			return false, nil
		case errors.Is(err, ErrCurrent):
			return false, nil
		default:
			return false, err
		}
	})
	if err != nil {
		if errors.Is(err, ErrCurrent) {
			if refused != nil {
				return Plan{}, Target{}, refused
			}
			return Plan{}, Target{}, ErrCurrent
		}
		return Plan{}, Target{}, errors.Join(ErrUnavailable, err)
	}
	programs, err := guidanceOnlyPrograms(installed, target)
	if err != nil {
		return Plan{}, Target{}, err
	}
	currentDashboard, nextDashboard := installed.WorkspaceSurfaces.Dashboard, target.Inspection.Descriptor.WorkspaceSurfaces.Dashboard
	pageChange, treeChange := dashboardPartChanges(currentDashboard, nextDashboard)
	plan := Plan{
		OwnerID: ownerID, PluginID: installed.Name,
		FromVersion: installed.Version, FromFingerprint: installed.ComponentFingerprint, FromGeneration: installed.EvidenceGeneration(),
		ToVersion: target.Inspection.Descriptor.Version, ToFingerprint: target.Inspection.Fingerprint,
		Programs: programs, TrashedHomes: trashed,
		ReviewFingerprint:   target.Inspection.Report.Fingerprint,
		IconChanged:         installed.IconPNG != target.Inspection.Report.IconPNG,
		DashboardChange:     dashboardChange(currentDashboard, nextDashboard),
		DashboardPageChange: pageChange, DashboardTreeChange: treeChange,
	}
	homeIDs := make([]string, 0, len(homes))
	for _, home := range homes {
		planned, err := s.planHome(plan, ownerID, home)
		if err != nil {
			return Plan{}, Target{}, err
		}
		plan.Homes = append(plan.Homes, planned)
		homeIDs = append(homeIDs, home.ID)
	}
	if busy, err := s.repairActive(ctx, homeIDs); err != nil {
		return Plan{}, Target{}, errors.Join(ErrUnavailable, err)
	} else if busy {
		return Plan{}, Target{}, ErrRepairActive
	}
	return plan, target, nil
}

func (s *Service) installedRecord(pluginID string) (plugin.InstalledPlugin, error) {
	installed, found, err := s.installedPackage(pluginID)
	if err == nil && !found {
		err = ErrNoHomes
	}
	return installed, err
}

// pinnedHomes returns the live Homes whose provider pin names the package,
// sorted by ID, and counts those in the Trash. It reads the same provenance
// the replacement guard does.
func (s *Service) pinnedHomes(pluginID string) ([]*workspace.Workspace, int, error) {
	ids, err := s.workspaces.List()
	if err != nil {
		return nil, 0, errors.Join(ErrUnavailable, err)
	}
	var homes []*workspace.Workspace
	trashed := 0
	for _, id := range ids {
		candidate, err := s.workspaces.Get(id)
		if err != nil || candidate == nil {
			return nil, 0, errors.Join(ErrUnavailable, err)
		}
		state := candidate.GetAssistantProgramState()
		if state == nil {
			continue
		}
		owner := state.HomeProvider
		if owner == nil && state.GroupTemplate != nil {
			owner = state.GroupTemplate.ProgramHomeOwner
		}
		if owner == nil || owner.PluginID != pluginID {
			continue
		}
		if candidate.Status == workspace.StatusTrashed || candidate.Status == workspace.StatusMissing {
			trashed++
			continue
		}
		homes = append(homes, candidate)
	}
	slices.SortFunc(homes, func(a, b *workspace.Workspace) int { return strings.Compare(a.ID, b.ID) })
	return homes, trashed, nil
}

// guidanceOnlyPrograms accepts a target that differs from the installed
// package only in Home role prompts and skill text, the additive Home sections,
// and its plugin dashboard, and describes each Home declaration's move.
func guidanceOnlyPrograms(installed plugin.InstalledPlugin, target Target) ([]PlanProgram, error) {
	next := target.Inspection.Descriptor
	if next.Name != installed.Name || next.WorkspaceSurfaces == nil || len(target.Inspection.Fingerprint) != 64 {
		return nil, ErrNotGuidanceOnly
	}
	if next.Version == installed.Version && target.Inspection.Fingerprint == installed.ComponentFingerprint {
		return nil, ErrCurrent
	}
	if order, comparable := reviewedintegration.CompareVersions(next.Version, installed.Version); comparable && order < 0 {
		return nil, ErrCurrent // Moving back to an older release is not offered.
	}
	// The package must still contribute nothing but its Homes: no services or
	// MCP servers, the same skill names, and the same blueprints, except the one
	// class a Base update takes: the newer release adds exactly one team of its
	// own for a Base it declares (plain-song-team R31).
	if len(next.MCPServers) != 0 || len(installed.MCPServers) != 0 {
		return nil, ErrNotGuidanceOnly
	}
	addedTeam, err := addedOwnTeam(installed, next)
	if err != nil {
		return nil, err
	}
	nextSkills := make([]string, 0, len(next.Skills))
	for _, skill := range next.Skills {
		nextSkills = append(nextSkills, skill.Name)
	}
	installedSkills := append([]string(nil), installed.Skills...)
	slices.Sort(nextSkills)
	slices.Sort(installedSkills)
	if !slices.Equal(nextSkills, installedSkills) {
		return nil, ErrNotGuidanceOnly
	}
	currentHomes, nextHomes := installed.WorkspaceSurfaces.AssistantProgramHomes, next.WorkspaceSurfaces.AssistantProgramHomes
	if len(currentHomes) != len(nextHomes) {
		return nil, ErrNotGuidanceOnly
	}
	programs := make([]PlanProgram, 0, len(currentHomes))
	var addsProfile, addsResource, addsProjectCard, addsProjectSheet, addsDefaultName, addsTagsField, addsTagKinds bool
	teamAttached := false
	allowDisplayWords := slices.Contains(next.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeatureHomeDisplayWordsV1)
	var changesDisplayWords, addsExperience, addsStudioQuestions bool
	for index := range currentHomes {
		change, err := projecttemplates.AcceptedHomeChange(currentHomes[index], nextHomes[index], allowDisplayWords)
		if err != nil {
			return nil, ErrNotGuidanceOnly
		}
		var declarations *workspace.ReviewedHomeDeclarations
		if len(change.DisplayWords) != 0 {
			changesDisplayWords = true
			declarations = &workspace.ReviewedHomeDeclarations{
				Before: currentHomes[index].AssistantProgram(), After: nextHomes[index].AssistantProgram(),
			}
		}
		addsDefaultName = addsDefaultName || change.AddedDefaultHomeName != ""
		addsProfile = addsProfile || change.AddsHomeProfile
		addsExperience = addsExperience || change.AddsExperience
		if change.AddsStudioQuestions {
			if !nextHomes[index].HomeProfile.SupportsStudio(next.Name, nextHomes[index].ID) {
				return nil, ErrNotGuidanceOnly
			}
			addsStudioQuestions = true
		}
		addsProjectCard = addsProjectCard || change.AddsProjectCard
		addsProjectSheet = addsProjectSheet || change.AddsProjectSheet
		addsTagsField = addsTagsField || change.AddsTagsField
		addsTagKinds = addsTagKinds || change.TagKinds != nil
		addsResource = addsResource || len(change.AddedResourceAttachments) > 0
		var tagKinds *PlanTagKinds
		if kinds := change.TagKinds; kinds != nil {
			tagKinds = &PlanTagKinds{FieldLabel: kinds.FieldLabel, Added: kinds.Added,
				Kinds: append([]string(nil), kinds.Kinds...), Words: kinds.Words}
			if card := nextHomes[index].ProjectCard; card != nil {
				tagKinds.Noun = card.Noun
			}
		}
		added := make([]PlanResourceAttachment, 0, len(change.AddedResourceAttachments))
		for _, attachment := range change.AddedResourceAttachments {
			added = append(added, PlanResourceAttachment{
				ProviderPluginID: attachment.ProviderPluginID, BlueprintID: attachment.BlueprintID,
				Label: attachment.Label, Description: attachment.Description,
			})
		}
		// A song-team attachment is taken only as the last one the newer release
		// appends, and only when it names the one team the release itself adds
		// for this Base. Any other is a different Base and is refused.
		var addsTeam *PlanProjectTeam
		for _, attachment := range change.AddedProjectAttachments {
			appended := nextHomes[index].AllowedProjectAttachments
			if addedTeam == nil || teamAttached || appended[len(appended)-1] != attachment ||
				!attachmentNamesTeam(attachment, next.Name, nextHomes[index].ID, *addedTeam) {
				return nil, ErrNotGuidanceOnly
			}
			teamAttached = true
			addsTeam = planProjectTeam(*addedTeam)
			if card := nextHomes[index].ProjectCard; card != nil {
				addsTeam.NounPlural = card.NounPlural
			}
		}
		home := currentHomes[index]
		// An added card, or fields appended to one, puts the newer card's words
		// in the plan: the commit writes them on each Home with the pin, so the
		// Manager and each song's agents read the new fields (home-songs-style).
		var words *workspace.ProjectCardWords
		if change.AddsProjectCard || len(change.AddedProjectCardFields) > 0 {
			words = nextHomes[index].ProjectCard.Snapshot(next.Name, next.Version)
		}
		addedFields := make([]PlanProjectCardField, 0, len(change.AddedProjectCardFields))
		for _, field := range change.AddedProjectCardFields {
			addedFields = append(addedFields, PlanProjectCardField{ID: field.ID, Label: field.Label, Kind: field.Kind})
		}
		programs = append(programs, PlanProgram{
			ReviewedDeclarations: declarations,
			AddsExperience:       change.AddsExperience,
			AddsStudioQuestions:  change.AddsStudioQuestions,
			DisplayWords:         change.DisplayWords,
			AddedDefaultHomeName: change.AddedDefaultHomeName,
			AddsProjectCard:      change.AddsProjectCard, ProjectCardNoun: change.ProjectCardNoun,
			ProjectCardNounPlural: change.ProjectCardNounPlural, ProjectCardWords: words,
			AddsProjectCardFields: addedFields,
			AddsProjectSheet:      change.AddsProjectSheet, ProjectSheetNounPlural: change.ProjectSheetNounPlural,
			ProgramID: home.ID,
			From: workspace.AssistantProgramHomeOwner{
				PluginID: installed.Name, PluginVersion: installed.Version, ProgramID: home.ID,
				HomeSchemaVersion: home.SchemaVersion, HomeVersion: home.Version,
				DeclarationDigest: projecttemplates.AssistantProgramHomeDigest(home),
				PluginGeneration:  installed.EvidenceGeneration(), ComponentFingerprint: installed.ComponentFingerprint,
			},
			ToDeclarationDigest: projecttemplates.AssistantProgramHomeDigest(nextHomes[index]),
			RolePrompts:         change.RolePrompts,
			AddsHomeProfile:     change.AddsHomeProfile, HomeProfileTitle: change.HomeProfileTitle,
			AddsResourceAttachments: added,
			TagKinds:                tagKinds,
			AddsProjectTeam:         addsTeam,
		})
	}
	// A team the release adds is one the Base allows, or the release is not
	// this class.
	if addedTeam != nil && !teamAttached {
		return nil, ErrNotGuidanceOnly
	}
	// A type rename is not a vehicle for changing creation defaults or
	// opening new data or resource surfaces, even on a different Base in the
	// same package. Those upgrades still have their own review. Dashboard
	// assets (e.g. the Songs page's copy) can change under the same contract.
	if changesDisplayWords && (addsDefaultName || addsProfile || addsStudioQuestions || addsProjectSheet || addsResource || addedTeam != nil ||
		!sameJSON(installed.WorkspaceSurfaces.Dashboard, next.WorkspaceSurfaces.Dashboard)) {
		return nil, ErrNotGuidanceOnly
	}
	// Everything outside the Home declarations must be byte-identical, with one
	// exception per additive class: a release that adds a profile card or a
	// resource attachment must also start requiring the host feature that
	// gates it. That feature is set aside only when the addition actually
	// happened and the installed release did not already require it.
	//
	// The plugin's dashboard is set aside as well. It is plugin-level, not part
	// of any Home, and nothing a Home stores depends on it: its page and what it
	// reads are covered by the target fingerprint the plan pins, and the review
	// lists the tab and every data group it reads (plugin dashboards PRD 39).
	withoutHomes := func(contribution plugin.SurfaceContribution, setAside []string) ([]byte, error) {
		contribution.Name, contribution.Version, contribution.AssistantProgramHomes = "", "", nil
		contribution.Dashboard = nil
		// The one blueprint an added team brings is set aside with it; any
		// other blueprint is still compared byte for byte.
		if addedTeam != nil {
			contribution.Blueprints = slices.DeleteFunc(slices.Clone(contribution.Blueprints),
				func(blueprint plugin.ContributedBlueprint) bool { return blueprint.ID == addedTeam.ID })
		}
		contribution.RequiresHostFeatures = slices.DeleteFunc(slices.Clone(contribution.RequiresHostFeatures),
			func(feature string) bool { return slices.Contains(setAside, feature) })
		return json.Marshal(contribution)
	}
	current, err := withoutHomes(*installed.WorkspaceSurfaces, nil)
	if err != nil {
		return nil, ErrNotGuidanceOnly
	}
	var setAside []string
	if addsStudioQuestions {
		features := next.WorkspaceSurfaces.RequiresHostFeatures
		if !slices.Contains(features, plugin.HostFeatureHomeProfileV1) || !slices.Contains(features, plugin.HostFeatureHomeStudioQuestionsV1) {
			return nil, ErrNotGuidanceOnly
		}
		if !slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeatureHomeStudioQuestionsV1) {
			setAside = append(setAside, plugin.HostFeatureHomeStudioQuestionsV1)
		}
	}
	if addsExperience {
		if !plugin.HasHomeExperienceFeatures(next.WorkspaceSurfaces.RequiresHostFeatures) {
			return nil, ErrNotGuidanceOnly
		}
		for _, feature := range []string{plugin.HostFeatureHomeSetupIntroV1, plugin.HostFeatureHomeOverviewV1, plugin.HostFeatureHomeManagerActionsV1} {
			if !slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, feature) {
				setAside = append(setAside, feature)
			}
		}
	}
	if changesDisplayWords && !slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeatureHomeDisplayWordsV1) {
		setAside = append(setAside, plugin.HostFeatureHomeDisplayWordsV1)
	}
	if addsDefaultName && !slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeatureHomeCreationNameV1) {
		setAside = append(setAside, plugin.HostFeatureHomeCreationNameV1)
	}
	if addsProfile && !slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeatureHomeProfileV1) {
		setAside = append(setAside, plugin.HostFeatureHomeProfileV1)
	}
	if addsResource && !slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeatureResourceWorkspacesV1) {
		setAside = append(setAside, plugin.HostFeatureResourceWorkspacesV1)
	}
	// project_card_words_v1 may start being required only by a release that
	// actually adds the section (FR10).
	if addsProjectCard && !slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeatureProjectCardWordsV1) {
		setAside = append(setAside, plugin.HostFeatureProjectCardWordsV1)
	}
	// project_card_tags_field_v1 likewise only with a release that brings a
	// tags field, appended to a card or inside an added one (home-songs-style).
	if addsTagsField && !slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeatureProjectCardTagsFieldV1) {
		setAside = append(setAside, plugin.HostFeatureProjectCardTagsFieldV1)
	}
	// project_card_tag_kinds_v1 likewise only with a release that brings kinds
	// to the tags field (tags-by-kind R32).
	if addsTagKinds && !slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeatureProjectCardTagKindsV1) {
		setAside = append(setAside, plugin.HostFeatureProjectCardTagKindsV1)
	}
	// home_project_teams_v1 and template_group_requirements_v1 likewise only
	// with a release that adds its own team (plain-song-team R31).
	if addedTeam != nil {
		for _, feature := range []string{plugin.HostFeatureHomeProjectTeamsV1, plugin.HostFeatureTemplateGroupRequirementsV1} {
			if !slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, feature) {
				setAside = append(setAside, feature)
			}
		}
	}
	// home_sheet_v1 likewise only with a release that adds the section.
	if addsProjectSheet && !slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeatureHomeSheetV1) {
		setAside = append(setAside, plugin.HostFeatureHomeSheetV1)
	}
	// plugin_dashboard_v1 may start being required only by a release that has
	// a dashboard. A tree does not need it, but install lets a tree require it
	// too, so it is set aside for either kind.
	if next.WorkspaceSurfaces.Dashboard != nil && !slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeaturePluginDashboardV1) {
		setAside = append(setAside, plugin.HostFeaturePluginDashboardV1)
	}
	// plugin_dashboard_tree_v1 likewise only with a release whose dashboard
	// declares a file tree (home-song-tree R7).
	if next.WorkspaceSurfaces.Dashboard.HasFileTree() && !slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeaturePluginDashboardTreeV1) {
		setAside = append(setAside, plugin.HostFeaturePluginDashboardTreeV1)
	}
	// plugin_dashboard_page_and_tree_v1 likewise only with a release whose
	// dashboard declares both a page and a file tree; the review names the tab,
	// lists what it reads and names the tree's columns.
	if next.WorkspaceSurfaces.Dashboard.HasFileTree() && next.WorkspaceSurfaces.Dashboard.HasPage() &&
		!slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeaturePluginDashboardPageAndTreeV1) {
		setAside = append(setAside, plugin.HostFeaturePluginDashboardPageAndTreeV1)
	}
	// plugin_dashboard_home_labels_v1 likewise only with a release whose page
	// reads the Home's tags and groups; the review lists that read in its own
	// words.
	if next.WorkspaceSurfaces.Dashboard.ReadsHomeLabels() &&
		!slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeaturePluginDashboardHomeLabelsV1) {
		setAside = append(setAside, plugin.HostFeaturePluginDashboardHomeLabelsV1)
	}
	// plugin_dashboard_screens_v1 likewise only with a release whose page may
	// ask Ori to show a screen of Ori's own; the review lists each screen.
	if next.WorkspaceSurfaces.Dashboard.AsksForScreens() &&
		!slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeaturePluginDashboardScreensV1) {
		setAside = append(setAside, plugin.HostFeaturePluginDashboardScreensV1)
	}
	// plugin_dashboard_list_screen_v1 likewise only with a release whose page
	// may ask for Ori's own list of the Home's projects; the review says the
	// tab takes the place of Ori's own button for it on the plugin's own Home,
	// which a Home package's Home is.
	if next.WorkspaceSurfaces.Dashboard.AsksForProjectList() &&
		!slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeaturePluginDashboardListScreenV1) {
		setAside = append(setAside, plugin.HostFeaturePluginDashboardListScreenV1)
	}
	// plugin_dashboard_home_fill_v1 likewise only with a release whose page reads
	// how the filling stands or may ask for Ori's own question about it; the
	// review lists that read and that screen in their own words.
	if next.WorkspaceSurfaces.Dashboard.UsesHomeFill() &&
		!slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeaturePluginDashboardHomeFillV1) {
		setAside = append(setAside, plugin.HostFeaturePluginDashboardHomeFillV1)
	}
	// plugin_dashboard_hosts_v1 likewise only with a release whose dashboard
	// declares outside hosts; the review lists each host and its reason.
	if next.WorkspaceSurfaces.Dashboard != nil && len(next.WorkspaceSurfaces.Dashboard.Hosts) > 0 &&
		!slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeaturePluginDashboardHostsV1) {
		setAside = append(setAside, plugin.HostFeaturePluginDashboardHostsV1)
	}
	// plugin_dashboard_keys_v1 likewise only with a release whose dashboard
	// declares keys; the review lists each key and the host it is sent to.
	if next.WorkspaceSurfaces.Dashboard != nil && len(next.WorkspaceSurfaces.Dashboard.Keys) > 0 &&
		!slices.Contains(installed.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeaturePluginDashboardKeysV1) {
		setAside = append(setAside, plugin.HostFeaturePluginDashboardKeysV1)
	}
	candidate, err := withoutHomes(*next.WorkspaceSurfaces, setAside)
	if err != nil || !bytes.Equal(current, candidate) {
		return nil, ErrNotGuidanceOnly
	}
	return programs, nil
}

// addedOwnTeam is the one team the newer release adds for a Base it declares
// (plain-song-team R31): the package's own team, which the plugin loader has
// held to "runs nothing", with home_project_teams_v1 required. Blueprints that
// are the same in both releases are no change (nil). Any other difference in
// blueprints (a second one, one removed or changed, one for another Base, one
// with a capability) is not this class.
func addedOwnTeam(installed plugin.InstalledPlugin, next plugin.PluginDescriptor) (*plugin.ResolvedBlueprint, error) {
	if sameBlueprints(installed.ResolvedBlueprints, next.ResolvedBlueprints) {
		return nil, nil
	}
	if len(installed.ResolvedBlueprints) != 0 || len(installed.WorkspaceSurfaces.Blueprints) != 0 ||
		len(next.ResolvedBlueprints) != 1 || len(next.WorkspaceSurfaces.Blueprints) != 1 ||
		!slices.Contains(next.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeatureHomeProjectTeamsV1) {
		return nil, ErrNotGuidanceOnly
	}
	added := next.ResolvedBlueprints[0]
	project := added.Template.AssistantProject
	if added.ID != next.WorkspaceSurfaces.Blueprints[0].ID || len(next.WorkspaceSurfaces.Blueprints[0].Capabilities) != 0 ||
		!plugin.IsOwnHomeTeam(next.Name, added.Template) || project.IsResource() ||
		!slices.ContainsFunc(next.WorkspaceSurfaces.AssistantProgramHomes, func(home projecttemplates.AssistantProgramHome) bool {
			return home.ID == project.Home.ProgramID && home.SchemaVersion == project.Home.HomeSchemaVersion
		}) {
		return nil, ErrNotGuidanceOnly
	}
	return &added, nil
}

// sameBlueprints reports whether two releases resolve the same blueprints:
// the same IDs, versions, skeletons and declarations, whatever release
// number their owner carries.
func sameBlueprints(installed, next []plugin.ResolvedBlueprint) bool {
	if len(installed) != len(next) {
		return false
	}
	shape := func(blueprint plugin.ResolvedBlueprint) ([]byte, error) {
		template := blueprint.Template
		template.PluginOwner, template.Path, template.HasSkeleton = nil, "", false
		return json.Marshal(struct {
			ID, Skeleton string
			Version      int
			Template     projecttemplates.Template
		}{blueprint.ID, blueprint.SkeletonDigest, blueprint.Version, template})
	}
	for index := range installed {
		before, beforeErr := shape(installed[index])
		after, afterErr := shape(next[index])
		if beforeErr != nil || afterErr != nil || !bytes.Equal(before, after) {
			return false
		}
	}
	return true
}

// attachmentNamesTeam reports whether a Base's appended song attachment is
// exactly the team the release adds for that Base.
func attachmentNamesTeam(attachment projecttemplates.AssistantProgramAllowedProjectAttachment, pluginID, programID string, team plugin.ResolvedBlueprint) bool {
	project := team.Template.AssistantProject
	return project.Home.ProgramID == programID && !attachment.IsResource() &&
		attachment.Accepts(pluginID, team.ID, project.ID, project.SchemaVersion, project.Version, "")
}

// planProjectTeam is the added team as the review names it: its roles, and
// the apps whose songs it takes, by the host table's names for its file
// types (a type the table does not know names no app).
func planProjectTeam(team plugin.ResolvedBlueprint) *PlanProjectTeam {
	added := &PlanProjectTeam{BlueprintID: team.ID}
	for _, role := range team.Template.AssistantProject.Roles {
		added.RoleLabels = append(added.RoleLabels, role.Label)
	}
	if connection := team.Template.ProjectConnection; connection != nil && connection.AttachExisting != nil {
		for _, fileType := range connection.AttachExisting.EntryExtensions {
			if name := folderdigest.ToolNameForFileType(fileType); name != "" && !slices.Contains(added.Apps, name) {
				added.Apps = append(added.Apps, name)
			}
		}
	}
	return added
}

// dashboardChange compares the installed and target dashboard declarations.
// A change to the page's files alone is not reported here; it is in the
// fingerprint the plan pins.
func dashboardChange(current, next *plugin.ContributedDashboard) string {
	switch {
	case current == nil && next == nil:
		return ""
	case current == nil:
		return DashboardAdded
	case next == nil:
		return DashboardRemoved
	}
	return partChange(true, true, current, next)
}

// dashboardPartChanges compares each part a dashboard may declare on its own:
// its page (everything but the tree) and its file tree. A release that adds a
// page beside a tree it already had changes the page and leaves the tree.
func dashboardPartChanges(current, next *plugin.ContributedDashboard) (page, tree string) {
	pageOf := func(dashboard *plugin.ContributedDashboard) *plugin.ContributedDashboard {
		if !dashboard.HasPage() {
			return nil
		}
		only := *dashboard
		only.FileTree = nil
		return &only
	}
	treeOf := func(dashboard *plugin.ContributedDashboard) *plugin.DashboardFileTree {
		if dashboard == nil {
			return nil
		}
		return dashboard.FileTree
	}
	page = partChange(current.HasPage(), next.HasPage(), pageOf(current), pageOf(next))
	tree = partChange(current.HasFileTree(), next.HasFileTree(), treeOf(current), treeOf(next))
	return page, tree
}

// partChange is the change kind for one declaration that was or was not there
// before and is or is not there now.
func partChange(had, has bool, before, after any) string {
	switch {
	case !had && !has:
		return ""
	case !had:
		return DashboardAdded
	case !has:
		return DashboardRemoved
	}
	encodedBefore, beforeErr := json.Marshal(before)
	encodedAfter, afterErr := json.Marshal(after)
	if beforeErr != nil || afterErr != nil || !bytes.Equal(encodedBefore, encodedAfter) {
		return DashboardChanged
	}
	return ""
}

// upgrade describes the move of one program's Homes. Before the replacement
// the target's content generation is not yet known; review checks use the
// generation the replacement will assign.
func (p Plan) upgrade(programID, operationID string, generation uint64, at time.Time) (workspace.HomeProviderUpgrade, bool) {
	for _, program := range p.Programs {
		if program.ProgramID != programID {
			continue
		}
		to := program.From
		to.PluginVersion, to.DeclarationDigest = p.ToVersion, program.ToDeclarationDigest
		to.PluginGeneration, to.ComponentFingerprint = generation, p.ToFingerprint
		prompts := make(map[string]workspace.HomeRolePromptChange, len(program.RolePrompts))
		for _, change := range program.RolePrompts {
			prompts[change.RoleID] = workspace.HomeRolePromptChange{Old: change.Old, New: change.New}
		}
		return workspace.HomeProviderUpgrade{OperationID: operationID, From: program.From, To: to, RolePrompts: prompts,
			ReviewedDeclarations: program.ReviewedDeclarations, UpgradedAt: at.UTC(), ProjectCardWords: program.ProjectCardWords.Clone()}, true
	}
	return workspace.HomeProviderUpgrade{}, false
}

func (p Plan) program(programID string) (PlanProgram, bool) {
	for _, program := range p.Programs {
		if program.ProgramID == programID {
			return program, true
		}
	}
	return PlanProgram{}, false
}

func (s *Service) planHome(plan Plan, ownerID string, home *workspace.Workspace) (PlanHome, error) {
	state := home.GetAssistantProgramState()
	if home.OwnerUserID != ownerID || state.Key.Normalize().OwnerUserID != strings.TrimSpace(ownerID) {
		return PlanHome{}, ErrOtherOwner
	}
	if state.HomeProvider == nil {
		return PlanHome{}, ErrPinMismatch
	}
	program, found := plan.program(state.HomeProvider.ProgramID)
	upgrade, ok := plan.upgrade(state.HomeProvider.ProgramID, "review", plan.FromGeneration+1, s.now())
	if !found || !ok {
		return PlanHome{}, ErrPinMismatch
	}
	if pending, err := upgrade.CheckHome(home); err != nil || !pending {
		return PlanHome{}, ErrPinMismatch
	}
	if !homeMirrorsAgree(s.workspaces, home) {
		return PlanHome{}, ErrMirrorsDisagree
	}
	planned := PlanHome{HomeID: home.ID, Name: home.Name, ProgramID: program.ProgramID, StateRevision: state.StateRevision}
	// A Base's description is copied from the type description when it is
	// created. It follows a reviewed wording change only while it is still
	// that copy, as an agent's prompt follows its role's.
	if pair := program.ReviewedDeclarations; pair != nil && pair.Before != nil && pair.After != nil &&
		pair.Before.StationDescription != pair.After.StationDescription {
		planned.Description = DescriptionKeep
		if workspace.DescriptionFollowsType(home.Description, pair.Before.StationDescription) {
			planned.Description = DescriptionReplace
		}
	}
	projects, err := workspace.NewAssistantProgramStore(s.workspaces).LinkedProjects(home.ID)
	if err != nil {
		return PlanHome{}, errors.Join(ErrUnavailable, err)
	}
	if len(projects) > maxProjectsPerHome {
		return PlanHome{}, ErrTooLarge
	}
	for _, project := range projects {
		canonical, agree := projectForUpgradeReview(s.workspaces, project)
		if !agree {
			return PlanHome{}, ErrMirrorsDisagree
		}
		if pending, err := upgrade.CheckProject(canonical, home.ID, state.Declaration); err != nil || (upgrade.ReviewedDeclarations != nil && !pending) {
			return PlanHome{}, ErrPinMismatch
		}
		planned.Projects = append(planned.Projects, PlanProject{ID: project.ID, Name: project.Name})
	}
	slices.SortFunc(planned.Projects, func(a, b PlanProject) int { return strings.Compare(a.ID, b.ID) })
	for _, change := range program.RolePrompts {
		for _, binding := range state.HomeBindings.Bindings {
			if binding.RoleID != change.RoleID {
				continue
			}
			// An equipped holder's role prompt is read from the Home's
			// declaration at run time, so the rebind alone updates it; its own
			// instructions are not the role's and are never replaced.
			if _, equipped := workspace.EquippedRecord(state, binding.RoleID); equipped {
				continue
			}
			profile, profileFound := s.profiles.GetAgent(binding.AgentName)
			copyAgent, copyFound, copyErr := s.workspaces.GetWorkspaceAgent(home.ID, binding.AgentName)
			if copyErr != nil {
				return PlanHome{}, errors.Join(ErrUnavailable, copyErr)
			}
			planned.Agents = append(planned.Agents, PlanAgent{
				RoleID: change.RoleID, RoleLabel: change.Label, AgentName: binding.AgentName,
				Profile:  promptAction(profileFound && profile != nil, promptOf(profile), change.Old),
				HomeCopy: promptAction(copyFound && copyAgent != nil, promptOf(copyAgent), change.Old),
			})
		}
	}
	return planned, nil
}

func promptAction(found bool, prompt, old string) string {
	switch {
	case !found:
		return AgentMissing
	case prompt == old:
		return AgentReplace
	default:
		return AgentKeep
	}
}

func homeMirrorsAgree(store workspace.Store, home *workspace.Workspace) bool {
	mirrors, ok := store.(workspace.MirrorWorkspaceProvider)
	if !ok {
		return true
	}
	folder, mirrored, err := mirrors.GetMirrorWorkspace(home.ID)
	if err != nil {
		return false
	}
	return !mirrored || (folder != nil && sameJSON(home.GetAssistantProgramState(), folder.GetAssistantProgramState()))
}

func projectForUpgradeReview(store workspace.Store, project *workspace.Workspace) (*workspace.Workspace, bool) {
	if !workspace.AssistantProjectLinkMirrorsAgree(store, project) {
		return nil, false
	}
	mirrors, ok := store.(workspace.MirrorWorkspaceProvider)
	if !ok {
		return project, true
	}
	folder, mirrored, err := mirrors.GetMirrorWorkspace(project.ID)
	if err != nil {
		return nil, false
	}
	if !mirrored {
		return project, true
	}
	// The lean SQLite projection omits provenance. Review the same folder
	// declaration that SyncStore will restore for the actual fenced write.
	primary := project.GetTemplateProvenance()
	return folder, folder != nil && (primary == nil || sameJSON(primary, folder.GetTemplateProvenance()))
}

func planDigest(plan Plan) (string, error) {
	data, err := json.Marshal(plan)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:]), nil
}

func sameJSON(left, right any) bool {
	leftJSON, leftErr := json.Marshal(left)
	rightJSON, rightErr := json.Marshal(right)
	return leftErr == nil && rightErr == nil && bytes.Equal(leftJSON, rightJSON)
}
