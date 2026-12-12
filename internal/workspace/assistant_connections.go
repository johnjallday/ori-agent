package workspace

// AssistantConnections returns only saved HQ connections that reach the hired
// profile itself. An older HQ with a different entry agent is not a grant.
// In particular the ordinary runtime's synthesized/core filesystem is absent.
func (w *Workspace) AssistantConnections(agent string) []MCPBinding {
	instance, ok := w.FindAgentInstance(agent, "")
	if !ok {
		return nil
	}
	var out []MCPBinding
	for _, b := range w.GetMCPBindings() {
		if assistantConnection(b) && w.instanceSelectsBinding(instance.ID, b, "") {
			out = append(out, b)
		}
	}
	return out
}

func assistantConnection(b MCPBinding) bool {
	return (b.AllowsAllTools() || len(b.AllowedTools) > 0) && b.IsRuntimeMCP() && !b.ManagedFiles && !isBuiltinWorkspaceFilesBinding(b) && b.ID != synthesizedFilesystemBindingID
}

func (w *Workspace) AssistantToolAllowed(agent string, b MCPBinding, tool string) bool {
	instance, ok := w.FindAgentInstance(agent, "")
	return ok && tool != "" && assistantConnection(b) && w.instanceReaches(instance.ID, b, tool)
}
