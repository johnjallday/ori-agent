package workspace

import "strings"

// FindUniqueAgentInstance is the fail-closed identity lookup for host context.
// Unlike FindAgentInstance, an explicit node must match the requested agent,
// and neither a missing node nor an ambiguous name selects a fallback instance.
func (w *Workspace) FindUniqueAgentInstance(agentName, nodeID string) (*AgentInstance, bool) {
	w.mu.RLock()
	defer w.mu.RUnlock()
	name, node := strings.TrimSpace(agentName), strings.TrimSpace(nodeID)
	if name == "" {
		return nil, false
	}
	var found *AgentInstance
	for _, instance := range w.AgentInstances {
		if !strings.EqualFold(strings.TrimSpace(instance.Name), name) || (node != "" && !strings.EqualFold(strings.TrimSpace(instance.NodeID), node)) {
			continue
		}
		if found != nil || strings.TrimSpace(instance.ID) == "" {
			return nil, false
		}
		copy := instance
		found = &copy
	}
	return found, found != nil
}
