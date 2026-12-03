package workspace

import (
	"fmt"
	"strings"

	"github.com/johnjallday/ori-agent/internal/logger"
)

// RenderRulesPromptSection is the rules section every run gets (workspace-rules
// FR10, FR11): every approved rule, in file order, with what the agent does
// about them. A workspace with no approved rules gets nothing (FR14). Rules are
// never budgeted: callers put this section where nothing trims it.
func RenderRulesPromptSection(rules []string) string {
	if len(rules) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString("## Workspace Rules\n\n")
	b.WriteString("The owner of this workspace set these rules. Follow every one of them on every run. ")
	b.WriteString("When a request conflicts with a rule, even a request from the owner, name the rule and ask before going against it.\n\n")
	for _, rule := range rules {
		b.WriteString("- ")
		b.WriteString(rule)
		b.WriteString("\n")
	}
	return b.String()
}

// RenderGoalBoundariesSection is the goal's Boundaries part in full, with the
// part's meaning, as a goal run's charter section shows it (FR1). A plain goal,
// or a charter without Boundaries, gives nothing (FR2).
func RenderGoalBoundariesSection(mission string) string {
	charter := ParseGoalCharter(mission)
	if !charter.IsCharter {
		return ""
	}
	body := strings.TrimSpace(StripGoalHints(charter.Parts[GoalPartBoundaries]))
	if body == "" {
		return ""
	}
	return fmt.Sprintf("## Boundaries — %s\n\nThis is the Boundaries part of the goal the owner wrote for this workspace. Hold to it on every run; when a request would cross it, name the line and ask before going ahead.\n\n%s\n",
		goalPartMeaning(GoalPartBoundaries), body)
}

// RenderStandingSection joins what the owner set for every run: the approved
// rules, then (when includeBoundaries) the goal's Boundaries. A goal run
// already carries its whole charter, so it asks for the rules only.
func RenderStandingSection(rules []string, mission string, includeBoundaries bool) string {
	parts := make([]string, 0, 2)
	if section := RenderRulesPromptSection(rules); section != "" {
		parts = append(parts, strings.TrimRight(section, "\n"))
	}
	if includeBoundaries {
		if section := RenderGoalBoundariesSection(mission); section != "" {
			parts = append(parts, strings.TrimRight(section, "\n"))
		}
	}
	if len(parts) == 0 {
		return ""
	}
	return strings.Join(parts, "\n\n") + "\n"
}

// WorkspaceStandingSection reads a workspace's approved rules and renders its
// standing section. A memory read failure drops the rules, never the run.
func WorkspaceStandingSection(resolver FolderResolver, ws *Workspace, includeBoundaries bool) string {
	if ws == nil {
		return ""
	}
	var rules []string
	if resolver != nil && strings.TrimSpace(ws.ID) != "" {
		read, err := NewMemoryStore(resolver).ApprovedRules(ws.ID)
		if err != nil {
			logger.Debug("Skipping workspace rules for a prompt", logger.Fields{"workspace_id": ws.ID, "error": err})
		}
		rules = read
	}
	return RenderStandingSection(rules, ws.Mission, includeBoundaries)
}
