package server

import (
	"context"
	"errors"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderagenthttp"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/projectstaffing"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Set up Base hires the Base's shared assistant (base-hires-assistant): the
// song team's one role, from exactly the release the tools step puts in place,
// hired by the same press once the tools are there, through the Base's own
// "Add your <role>" approval and hire. The card draws it beside the lead with
// a switch to leave it out; the switch only removes the hire.

// baseAssistant is the shared assistant the card shows and the press hires.
type baseAssistant struct {
	RoleID, Label, AgentRole, Description string
	// Name is the agent the hire makes: the name the card shows.
	Name string
	// TeamDigest is the song team the Base's approval is for.
	TeamDigest string
}

// toolsTeam is the song team the tools give the Base's songs: from the
// installed copy when the step only turns it on (or none runs), else from the
// exact release the step installs. false when that cannot be read.
func (c *musicHomeChoices) toolsTeam(ctx context.Context, t *baseTools) (projectstaffing.Team, bool) {
	b := c.b
	if t == nil || b == nil || b.pluginHandler == nil {
		return projectstaffing.Team{}, false
	}
	entry := t.Entry
	if t.ready() || t.Step == personalassistant.FolderInstallEnable {
		installed, err := b.pluginHandler.Manager().List()
		if err != nil {
			return projectstaffing.Team{}, false
		}
		for _, candidate := range installed {
			if candidate.Name == entry.PluginID && candidate.Version == t.Version {
				return teamFromBlueprints(entry.PluginID, entry.ExpectedBlueprintID, candidate.ResolvedBlueprints)
			}
		}
		return projectstaffing.Team{}, false
	}
	if b.server == nil || b.server.reviewedReleases == nil {
		return projectstaffing.Team{}, false
	}
	release, ok, err := b.server.reviewedReleases.integrationInstall(ctx, entry)
	if err != nil || !ok || release.version != t.Version {
		return projectstaffing.Team{}, false
	}
	return teamFromBlueprints(entry.PluginID, entry.ExpectedBlueprintID, release.blueprints)
}

// assistant is the shared assistant the press would hire on the new Base, or
// nil when there is none to offer: no tools that are or will be in place, a
// team that cannot be read, or one of more than one role.
func (c *musicHomeChoices) assistant(ctx context.Context, t *baseTools) *baseAssistant {
	b := c.b
	if t == nil || (!t.ready() && !t.runs()) || b == nil || b.projectStaffing == nil {
		return nil
	}
	team, ok := c.toolsTeam(ctx, t)
	if !ok {
		return nil
	}
	plan, err := b.projectStaffing.PlanShared("", team)
	if err != nil || plan.State != projectstaffing.SharedHire || strings.TrimSpace(plan.Name) == "" {
		return nil
	}
	return &baseAssistant{RoleID: plan.Role.ID, Label: strings.TrimSpace(plan.Role.Label), AgentRole: plan.Role.Role,
		Description: strings.TrimSpace(plan.Role.Description), Name: plan.Name, TeamDigest: team.Digest}
}

// assistantLabel names the assistant an integration's songs get, for the
// tools step's words when it cannot run; "" when that cannot be told.
func (c *musicHomeChoices) assistantLabel(ctx context.Context) func(reviewedintegration.Entry) string {
	return func(entry reviewedintegration.Entry) string {
		team, ok := folderAgentAppTeam(ctx, c.b, entry)
		if !ok || len(team.Roles) != 1 {
			return ""
		}
		return strings.TrimSpace(team.Roles[0].Label)
	}
}

// step is the hire's line in the press's steps.
func (a *baseAssistant) step(model string) folderagenthttp.HomeSetupStep {
	return folderagenthttp.HomeSetupStep{Kind: "assistant", Title: "Hire " + a.Name, Chip: model, Optional: true,
		Detail: "Approves it for this Base: it joins the songs you put on the map from here. No song workspace is made and no model is called."}
}

// card is the assistant's row on the card: what the approval covers, where it
// is turned off, and what leaving it out means.
func (a *baseAssistant) card() *folderagenthttp.HomeSetupAssistant {
	return &folderagenthttp.HomeSetupAssistant{Name: a.Name, Label: a.Label, AgentRole: a.AgentRole,
		Title: "Hire " + a.Name + " with the Base",
		Detail: "One " + a.Label + " for the Base. It joins the songs you put on the map from this Base, now and later. " +
			"Turn that off any time in Team and settings. Nothing starts: no ticket runs and no model is called.",
		OffTitle:  "No " + a.Label,
		OffDetail: "Nothing is approved and nobody is hired. The Base offers to add it later.",
	}
}

// agent is the assistant on the after side of the picture.
func (a *baseAssistant) agent() folderagenthttp.HomeSetupAgent {
	return folderagenthttp.HomeSetupAgent{Name: a.Name, Role: "Hired with the Base", New: true, AgentRole: a.AgentRole, Optional: true}
}

// hireAssistant hires the Base's shared assistant through the Base's own
// approval and hire, under the name the card showed. It returns "" when the
// Base has it, or the sentence that says why not and how to add it later.
func (c *musicHomeChoices) hireAssistant(ctx context.Context, owner, homeID string, a *baseAssistant, receipt string) string {
	if a == nil {
		return ""
	}
	b := c.b
	if b == nil || b.sessionHandler == nil {
		return a.Name + " could not be hired. Finish it from the Map."
	}
	_, err := b.sessionHandler.HireBaseAssistant(ctx, owner, homeID, a.TeamDigest, a.Name, "base-setup:"+receipt[:24]+":assistant")
	if err == nil {
		return ""
	}
	logger.Warn("Base set-up could not hire the Base's assistant", logger.Fields{"workspace_id": homeID, "role_id": a.RoleID, "error": err.Error()})
	switch {
	case errors.Is(err, sessionhttp.ErrBaseAssistantChanged):
		return a.Label + " changed since the review, so it was not hired. Add it from the Base's Team and settings."
	case errors.Is(err, projectstaffing.ErrNoModel):
		return a.Name + " was not hired: Ori has no default model it can use. Choose one in Settings, then finish it from the Map."
	case errors.Is(err, projectstaffing.ErrReservationHeld):
		return "An agent named " + a.Name + " already exists and Ori did not make it for this Base, so it was not hired. " +
			"Rename or remove it on the Agents page, then finish it from the Map."
	}
	return a.Name + " could not be hired. Finish it from the Map."
}

// recordAssistant is the set-up record's account of the approved assistant.
func (a *baseAssistant) record() *workspace.HomeSetupAssistant {
	if a == nil {
		return nil
	}
	return &workspace.HomeSetupAssistant{Label: a.Label, Name: a.Name, TeamDigest: a.TeamDigest}
}
