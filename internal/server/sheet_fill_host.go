package server

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/johnjallday/ori-agent/internal/chathttp"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projectstaffing"
	"github.com/johnjallday/ori-agent/internal/skills"
)

// wireSheetFill lets a Home ask its app assistant to fill in its sheet
// (docs/architecture/home-sheet.md), then closes requests a previous process
// left working. Every part of the host is looked up when a request is made, so
// the order of the builder's phases does not matter.
func (b *ServerBuilder) wireSheetFill() {
	if b.sessionHandler == nil {
		return
	}
	runner := b.sessionHandler.SetFillHost(projectlibrary.FillHost{
		Team:      b.sheetFillTeam,
		Assistant: b.sheetFillAssistant,
		Model: func(_ context.Context, _, agentName string) (projectlibrary.ManagerChat, string, error) {
			chat, ref, err := b.rootAgentToolModel(agentName)
			if err != nil {
				return nil, "", err
			}
			return chat, ref.Model, nil
		},
		Skill: b.sheetFillSkill,
		Call: func(ctx context.Context, installed plugin.InstalledPlugin, input json.RawMessage) (json.RawMessage, error) {
			if b.sheetFillCall == nil {
				return nil, plugin.ErrSheetFillUnavailable
			}
			return b.sheetFillCall(ctx, installed, input)
		},
	})
	if runner == nil {
		return
	}
	// A fill that ended may leave the latest scan its brief to write.
	runner.Ended = func(scope projectlibrary.Scope, request projectlibrary.FillRequest) {
		b.libraryManagerRunner.HandleFillEnded(scope, request)
	}
	if closed := runner.Sweep(); closed > 0 {
		logger.Info("Closed fills a previous process left working", logger.Fields{"count": closed})
	}
}

// homeFiller is the Home's fill runner for the manager's tool, or nil.
func (b *ServerBuilder) homeFiller() chathttp.HomeFiller {
	if runner := b.sessionHandler.FillRunner(); runner != nil {
		return runner
	}
	return nil
}

// managerFills is the runner for the manager's turn after a scan, looked up when
// it is used.
type managerFills struct{ builder *ServerBuilder }

func (m managerFills) Status(scope projectlibrary.Scope) *projectlibrary.FillStatus {
	return m.builder.sessionHandler.FillRunner().Status(scope)
}

// sheetFillTeam is the Home's project team, read from the installed app plugin
// as the Home opens projects with it. The recorded assistant holds its first
// required role.
func (b *ServerBuilder) sheetFillTeam(scope projectlibrary.Scope) (projectlibrary.FillTeam, bool) {
	if b.folderSetupHost == nil || b.workspaceStore == nil {
		return projectlibrary.FillTeam{}, false
	}
	home, err := b.workspaceStore.Get(scope.HomeID)
	if err != nil || home == nil {
		return projectlibrary.FillTeam{}, false
	}
	team, ok := b.folderSetupHost.projectTeam(home)
	if !ok || len(team.Roles) == 0 {
		return projectlibrary.FillTeam{}, false
	}
	role := team.Roles[0]
	return projectlibrary.FillTeam{PluginID: team.PluginID, BlueprintID: team.BlueprintID, Label: role.Label,
		Skills: append([]string(nil), role.Skills...)}, true
}

// sheetFillAssistant is the Home's recorded app assistant, whether or not its
// switch adds it to the projects the Home opens.
func (b *ServerBuilder) sheetFillAssistant(homeID string, team projectlibrary.FillTeam) (string, string) {
	if b.projectStaffing == nil {
		return "", projectlibrary.FillNoAssistant
	}
	name, err := b.projectStaffing.HomeAssistant(homeID, team.PluginID, team.BlueprintID)
	switch {
	case err == nil:
		return name, ""
	case errors.Is(err, projectstaffing.ErrAssistantMissing):
		return "", projectlibrary.FillAssistantMissing
	}
	return "", projectlibrary.FillNoAssistant
}

// sheetFillSkill is the text of a skill the named installed plugin packages; a
// skill of the same name from anywhere else is not it.
func (b *ServerBuilder) sheetFillSkill(pluginName, name string) (string, bool) {
	if b.skillsManager == nil {
		return "", false
	}
	skill, found, err := b.skillsManager.ResolvePluginSkillByName(name)
	if err != nil || !found || skill == nil || skill.Source != skills.SourcePlugin || skill.Plugin != pluginName ||
		len(skill.ValidationErrors) != 0 {
		return "", false
	}
	return skill.Prompt, true
}
