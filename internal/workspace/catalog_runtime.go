package workspace

import (
	"errors"
	"strings"

	agentstore "github.com/johnjallday/ori-agent/internal/store"
)

var ErrCatalogOnlyRuntime = errors.New("ask this assistant on the Catalog page; this assignment allows catalog lookups only")

// SeparateCatalogAssignment applies to Studio v2 and a v1 seat only after
// its owner switches it. Until then the legacy staffing flows still apply.
func SeparateCatalogAssignment(link *AssistantProjectLink) bool {
	if !AssistantProjectLinkIsResource(link) {
		return false
	}
	p := link.ProjectProvider
	if p.PluginID != "reaper-plugin" || p.BlueprintID != "reaper-studio" || p.ProjectTeamID != "reaper-studio-team" {
		return false
	}
	for _, b := range link.ProjectBindings.Bindings {
		if b.CatalogHireID != "" {
			return true
		}
	}
	return p.BlueprintVersion == 2
}

// CatalogOnlyRuntime prevents a resource assignment from falling through to
// the root profile's general chat, skills, native tools or ticket execution.
// The same definition in a song has a different link and instance.
func CatalogOnlyRuntime(st Store, workspaceID, name string, agents agentstore.AgentGetter) bool {
	if st == nil || strings.TrimSpace(workspaceID) == "" {
		return false
	}
	ws, err := st.Get(workspaceID)
	if err != nil || ws == nil {
		return false
	}
	matches := func(bound string) bool {
		if strings.EqualFold(strings.TrimSpace(name), bound) {
			return true
		}
		if agents == nil {
			return false
		}
		_, canonical, found := agentstore.ResolveAgent(agents, name)
		_, holder, ok := agentstore.ResolveAgent(agents, bound)
		return found && ok && strings.EqualFold(canonical, holder)
	}
	for _, inst := range ws.GetAgentInstances() {
		if inst.CatalogOnly && matches(inst.Name) {
			return true
		}
	}
	if link := ws.GetAssistantProjectLink(); link != nil {
		for _, b := range link.ProjectBindings.Bindings {
			if b.CatalogHireID != "" && matches(b.AgentName) {
				return true
			}
		}
	}
	return false
}
