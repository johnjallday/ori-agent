package workspace

import (
	"errors"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	agentstore "github.com/johnjallday/ori-agent/internal/store"
)

var ErrCatalogOnlyRuntime = errors.New("ask this assistant on the Catalog page; this assignment allows catalog lookups only")

func SeparateCatalogAssignment(link *AssistantProjectLink) bool {
	return SeparateCatalogRole(link) != ""
}

// SeparateCatalogRole reserves the current catalog seat for its own review.
// An older seat uses ordinary staffing until the owner switches it.
func SeparateCatalogRole(link *AssistantProjectLink) string {
	if !AssistantProjectLinkIsResource(link) {
		return ""
	}
	p := link.ProjectProvider
	app, ok := folderdigest.SharedAssistantForReader(p.PluginID)
	if !ok || p.BlueprintID != app.Catalog.BlueprintID || p.ProjectTeamID != app.Catalog.TeamID {
		return ""
	}
	if p.BlueprintVersion == app.Catalog.Version {
		return app.Catalog.RoleID
	}
	for _, b := range link.ProjectBindings.Bindings {
		if b.CatalogHireID != "" {
			return app.Catalog.RoleID
		}
	}
	return ""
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
