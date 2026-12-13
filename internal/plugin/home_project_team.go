package plugin

import (
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

// A Base's own project team (home_project_teams_v1) is a blueprint whose team
// names, as its Base, a Base the same package declares. The package that ships
// it is still a Base package: it contributes nothing a project runs, so its
// own team declares roles and the file types it opens, and nothing else
// (independent-program-homes.md §3.6).

// IsOwnHomeTeam reports whether a blueprint's team names the package that
// ships it as its Base provider.
func IsOwnHomeTeam(pluginID string, template projecttemplates.Template) bool {
	project := template.AssistantProject
	return project != nil && strings.EqualFold(project.Home.ProviderPluginID, strings.TrimSpace(pluginID))
}

// validateOwnHomeTeams refuses a package whose own team breaks the contract:
// it must require home_project_teams_v1, name a Base the package declares, run
// nothing, and be the only such team for that Base.
func validateOwnHomeTeams(contribution *SurfaceContribution, pluginID string, resolved []ResolvedBlueprint) error {
	if contribution == nil {
		return nil
	}
	declaresFeature := slices.Contains(contribution.RequiresHostFeatures, HostFeatureHomeProjectTeamsV1)
	teams := make(map[string]string, len(resolved))
	for _, blueprint := range resolved {
		if !IsOwnHomeTeam(pluginID, blueprint.Template) {
			continue
		}
		project := blueprint.Template.AssistantProject
		if !declaresFeature {
			return fmt.Errorf("plugin blueprint %q is a team for this package's own Base, which requires %s", blueprint.ID, HostFeatureHomeProjectTeamsV1)
		}
		declared := slices.ContainsFunc(contribution.AssistantProgramHomes, func(home projecttemplates.AssistantProgramHome) bool {
			return home.ID == project.Home.ProgramID && home.SchemaVersion == project.Home.HomeSchemaVersion
		})
		if !declared {
			return fmt.Errorf("plugin blueprint %q names this package as its Base provider, but the package declares no such Base", blueprint.ID)
		}
		if err := ownHomeTeamShape(blueprint.Template); err != nil {
			return fmt.Errorf("plugin blueprint %q: %w", blueprint.ID, err)
		}
		if other, taken := teams[project.Home.ProgramID]; taken {
			return fmt.Errorf("plugin blueprints %q and %q are both teams for one Base; a package ships at most one", other, blueprint.ID)
		}
		teams[project.Home.ProgramID] = blueprint.ID
	}
	return nil
}

var (
	errOwnTeamResource      = errors.New("a Base's own team is a project team, not a resource workspace")
	errOwnTeamRunsSomething = errors.New("a Base's own team runs nothing: no capability, tools, agents, runtime, setup, intake, inputs or standalone composition")
	errOwnTeamConnection    = errors.New("a Base's own team connects existing projects only")
	errOwnTeamPlacement     = errors.New("a Base's own team needs an existing Base (group_requirement schema 2, policy required, missing_home existing_only)")
)

// ownHomeTeamShape holds a Base's own team to "runs nothing": roles and the
// file types it opens, joined only to a Base that exists.
func ownHomeTeamShape(template projecttemplates.Template) error {
	project := template.AssistantProject
	connection := template.ProjectConnection
	requirement := template.GroupRequirement
	switch {
	case project.IsResource():
		return errOwnTeamResource
	case len(template.Capabilities) != 0 || !template.Tools.IsEmpty() || len(template.Agents) != 0 ||
		template.RuntimeRequirements != nil || template.SetupWizard != nil || strings.TrimSpace(template.SetupQuestID) != "" ||
		template.UserSetupQuest != nil || len(template.IntakeRequirements) != 0 || template.Inputs != nil ||
		template.StandaloneComposition != nil:
		return errOwnTeamRunsSomething
	case connection == nil || connection.AttachExisting == nil ||
		!connection.Supports(projecttemplates.ProjectConnectionExistingProject) ||
		connection.Supports(projecttemplates.ProjectConnectionNewProject):
		return errOwnTeamConnection
	case requirement == nil || requirement.SchemaVersion != projecttemplates.SplitGroupRequirementSchemaVersion ||
		requirement.Policy != projecttemplates.GroupPolicyRequired ||
		requirement.MissingHome != projecttemplates.MissingHomeExistingOnly ||
		requirement.AssistantProjectID != project.ID:
		return errOwnTeamPlacement
	}
	return nil
}
