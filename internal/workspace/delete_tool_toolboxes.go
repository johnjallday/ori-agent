package workspace

import (
	"fmt"
	"slices"
	"strings"
)

// Include current recipes even with no agents, and prior recipes only when an
// agent is actually pinned there. An absent connection is not a missing tick.
func deleteToolMissingFrom(ws *Workspace, bindingID, tool string) []string {
	var labels []string
	assignments := ws.ListToolboxAssignments()
	agents := map[string]string{}
	for _, a := range ws.GetAgentInstances() {
		agents[a.ID] = a.Name
	}
	for _, box := range ws.GetToolboxes() {
		versions := map[int64][]string{box.Version: nil}
		for _, a := range assignments {
			if a.ToolboxID == box.ID {
				versions[a.ToolboxVersion] = append(versions[a.ToolboxVersion], agents[a.AgentInstanceID])
			}
		}
		for version, names := range versions {
			recipe, err := box.ResolveVersion(version)
			if err != nil {
				continue
			}
			for _, ref := range recipe.MCPBindings {
				if !strings.EqualFold(ref.BindingID, bindingID) || ref.InheritsBindingTools || slices.ContainsFunc(ref.AllowedTools, func(n string) bool { return strings.EqualFold(n, tool) }) {
					continue
				}
				label := box.Name
				if version != box.Version {
					label = fmt.Sprintf("%s v%d", label, version)
				}
				slices.Sort(names)
				names = slices.Compact(names)
				names = slices.DeleteFunc(names, func(s string) bool { return s == "" })
				if len(names) > 0 {
					label += " (" + strings.Join(names, ", ") + ")"
				}
				labels = append(labels, label)
				break
			}
		}
	}
	slices.Sort(labels)
	return labels
}
