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

// SharedConversationScope prevents a shared profile from carrying a saved
// conversation into or out of one of its project contexts.
func (ws *Workspace) SharedConversationScope() bool {
	for _, inst := range ws.GetAgentInstances() {
		if inst.CatalogOnly {
			return true
		}
	}
	p := ws.assistantContextProvider()
	if p == nil {
		return false
	}
	app, ok := folderdigest.SharedAssistantForReader(p.PluginID)
	return ok && (p.BlueprintID == app.Catalog.BlueprintID || p.BlueprintID == app.Project.BlueprintID)
}

func (ws *Workspace) assistantContextProvider() *AssistantProjectProviderOwner {
	if link := ws.GetAssistantProjectLink(); link != nil {
		return link.ProjectProvider
	}
	if origin := ws.GetTemplateProvenance(); origin != nil && origin.GroupRequirement != nil {
		return origin.GroupRequirement.ProjectProvider
	}
	return nil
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
	return ws.catalogOnlyRuntime(name, agents)
}

func (ws *Workspace) catalogOnlyRuntime(name string, agents agentstore.AgentGetter) bool {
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
	link := ws.GetAssistantProjectLink()
	provider := ws.assistantContextProvider()
	catalog := false
	if provider != nil && provider.IsResource() {
		spec, ok := folderdigest.SharedAssistantForReader(provider.PluginID)
		catalog = ok && provider.BlueprintID == spec.Catalog.BlueprintID && provider.ProjectTeamID == spec.Catalog.TeamID
	}
	attached := false
	for _, inst := range ws.GetAgentInstances() {
		if (inst.CatalogOnly || catalog) && matches(inst.Name) {
			if inst.CatalogOnly {
				return true
			}
			attached = true
		}
	}
	if link != nil {
		for _, b := range link.ProjectBindings.Bindings {
			if b.CatalogHireID != "" && matches(b.AgentName) {
				return true
			}
		}
	}
	// A saved session or residual snapshot is not a new attachment.
	// Clearing the seat must not turn it into an unrestricted root chat.
	return catalog && !attached
}
