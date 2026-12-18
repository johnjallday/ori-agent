package foldersetup

import (
	"strings"

	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

// InboxFacts are what an inbox folder's setup plan is built from: the host's
// built-in recipe, the folder and workspace names, and the reviewed
// manager plan. The host reads every field from canonical state; the
// builder only words them.
type InboxFacts struct {
	Recipe        string
	RecipeVersion int
	// Intent is the promise the run is held to, the agent's create or reuse
	// included.
	Intent personalassistant.FolderInboxIntent
}

// Inbox plan lines, in the order the card shows them and the run reports them.
const (
	InboxFolderLine = "Linked where it is"
)

// BuildInboxPlan lists every consequence of Hire and build for an inbox folder
// and the machine-readable promise the run is held to. Nothing is installed
// and no model is needed: the requirements say so, and the plan carries no
// model witness to wait on. Every string is plain text and names no path.
func BuildInboxPlan(facts InboxFacts) personalassistant.FolderSetupPlan {
	intent := facts.Intent
	agent := strings.TrimSpace(intent.Agent.Name)
	agents := personalassistant.FolderPlanLine{
		Kind: personalassistant.FolderPlanAgents, Name: "Hire " + agent,
		Detail: "A new manager for your folder.",
	}
	if intent.Agent.Action == personalassistant.FolderSoftwareReuse {
		agents = personalassistant.FolderPlanLine{
			Kind: personalassistant.FolderPlanAgents, Name: "Assign " + agent,
			Detail: "Your saved agent joins the workspace exactly as it is saved. No second " + agent + " is made.",
		}
	}
	lines := []personalassistant.FolderPlanLine{
		agents,
		{
			Kind: personalassistant.FolderPlanWorkspace, Name: "A workspace named " + intent.WorkspaceName,
			Detail: "Your reviewed folder stays where it is as the work folder. Ori keeps its notes, settings and agents in a separate workspace folder, in no Base.",
		},
		{Kind: personalassistant.FolderPlanFolder, Name: InboxFolderLine, Detail: "The workspace links to this folder where it is."},
		{Kind: personalassistant.FolderPlanTask, Name: "No first ticket", Detail: "No file access, scan or monitoring starts when you hire."},
	}
	plan := personalassistant.NewFolderSetupPlan(lines)
	promise := intent
	plan.Intent = personalassistant.FolderSetupIntent{
		Placement: "standalone", Recipe: facts.Recipe, RecipeVersion: facts.RecipeVersion, Inbox: &promise,
	}
	plan.Visual = &personalassistant.FolderSetupVisual{
		Entity: &personalassistant.FolderSetupEntity{Kind: "workspace", Name: intent.WorkspaceName, Operation: personalassistant.FolderSoftwareCreate},
		// Nothing to download, and no model to configure for the hire.
		RequirementsChecked: true,
		Model:               &personalassistant.FolderSetupModel{State: personalassistant.FolderSetupModelNotNeeded},
	}
	return plan.Stamped()
}
