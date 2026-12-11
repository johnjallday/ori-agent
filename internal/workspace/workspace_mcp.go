package workspace

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// FindAgentInstance returns the workspace agent instance matching the provided node ID,
// or the first instance matching the agent name when node ID is empty.
func (w *Workspace) FindAgentInstance(agentName, nodeID string) (*AgentInstance, bool) {
	w.mu.RLock()
	defer w.mu.RUnlock()

	normalizedNodeID := strings.TrimSpace(nodeID)
	if normalizedNodeID != "" {
		for i := range w.AgentInstances {
			instance := w.AgentInstances[i]
			if strings.EqualFold(strings.TrimSpace(instance.NodeID), normalizedNodeID) {
				copy := instance
				return &copy, true
			}
		}
	}

	normalizedAgentName := strings.TrimSpace(agentName)
	if normalizedAgentName == "" {
		return nil, false
	}

	for i := range w.AgentInstances {
		instance := w.AgentInstances[i]
		if strings.EqualFold(strings.TrimSpace(instance.Name), normalizedAgentName) {
			copy := instance
			return &copy, true
		}
	}

	return nil, false
}

// GetMCPBindings returns a deep copy of the workspace MCP bindings so callers
// can never mutate the workspace's internal maps/slices (e.g. AllowedTools,
// CapabilityMappings) through the returned value.
func (w *Workspace) GetMCPBindings() []MCPBinding {
	w.mu.RLock()
	defer w.mu.RUnlock()

	if len(w.MCPBindings) == 0 {
		return nil
	}

	out := make([]MCPBinding, len(w.MCPBindings))
	for i, binding := range w.MCPBindings {
		out[i] = cloneBinding(binding)
	}
	return out
}

// GetMCPBinding returns a copy of the workspace MCP binding by ID.
func (w *Workspace) GetMCPBinding(bindingID string) (*MCPBinding, bool) {
	w.mu.RLock()
	defer w.mu.RUnlock()

	normalizedID := strings.TrimSpace(bindingID)
	if normalizedID == "" {
		return nil, false
	}

	for i := range w.MCPBindings {
		binding := w.MCPBindings[i]
		if strings.EqualFold(strings.TrimSpace(binding.ID), normalizedID) {
			copy := cloneBinding(binding)
			return &copy, true
		}
	}

	return nil, false
}

// UpsertMCPBinding creates or updates a workspace MCP binding.
func (w *Workspace) UpsertMCPBinding(binding MCPBinding) error {
	return w.upsertMCPBinding(binding, DeleteToolsOptIn)
}

// UpsertProvisionedMCPBinding is for Ori-owned connections whose provisioning
// code supplies their access policy. Never use for a template or plugin.
func (w *Workspace) UpsertProvisionedMCPBinding(binding MCPBinding) error {
	return w.upsertMCPBinding(binding, DeleteToolsProvisioned)
}

func (w *Workspace) upsertMCPBinding(binding MCPBinding, newMode DeleteToolMode) error {
	w.mu.Lock()
	defer w.mu.Unlock()

	binding.ID = strings.TrimSpace(binding.ID)
	binding.ServerName = strings.TrimSpace(binding.ServerName)
	if binding.ID == "" {
		return fmt.Errorf("binding ID is required")
	}
	if binding.ServerName == "" {
		return fmt.Errorf("server name is required")
	}
	if binding.CreatedAt.IsZero() {
		binding.CreatedAt = time.Now()
	}
	binding.UpdatedAt = time.Now()
	binding.EnabledDeleteTools = nil
	if binding.IsRuntimeMCP() {
		binding.DeleteToolMode = newMode
	} else {
		binding.DeleteToolMode = ""
	}

	for i := range w.MCPBindings {
		if strings.EqualFold(strings.TrimSpace(w.MCPBindings[i].ID), binding.ID) {
			old := w.MCPBindings[i]
			binding.CreatedAt = old.CreatedAt
			binding.ExplicitAccess = binding.ExplicitAccess || old.ExplicitAccess
			if old.ServerName == binding.ServerName && old.IsRuntimeMCP() == binding.IsRuntimeMCP() {
				binding.DeleteToolMode = old.DeleteToolMode
				binding.EnabledDeleteTools = old.EnabledDeleteTools
			}
			w.MCPBindings[i] = cloneBinding(binding)
			w.UpdatedAt = binding.UpdatedAt
			return nil
		}
	}

	w.MCPBindings = append(w.MCPBindings, cloneBinding(binding))
	w.UpdatedAt = binding.UpdatedAt
	return nil
}

// DeleteMCPBinding removes a workspace MCP binding by ID.
func (w *Workspace) DeleteMCPBinding(bindingID string) error {
	w.mu.Lock()
	defer w.mu.Unlock()

	normalizedID := strings.TrimSpace(bindingID)
	if normalizedID == "" {
		return fmt.Errorf("binding ID is required")
	}

	for i := range w.MCPBindings {
		if strings.EqualFold(strings.TrimSpace(w.MCPBindings[i].ID), normalizedID) {
			w.MCPBindings = append(w.MCPBindings[:i], w.MCPBindings[i+1:]...)
			for j := range w.AgentMCPAccess {
				w.AgentMCPAccess[j].EnabledBindingIDs = removeNormalizedValue(w.AgentMCPAccess[j].EnabledBindingIDs, normalizedID)
			}
			w.UpdatedAt = time.Now()
			return nil
		}
	}

	return fmt.Errorf("MCP binding %s not found in workspace", bindingID)
}

// GetAgentMCPAccess returns the MCP access rule for the given agent instance.
func (w *Workspace) GetAgentMCPAccess(agentInstanceID string) (*AgentMCPAccess, bool) {
	w.mu.RLock()
	defer w.mu.RUnlock()

	normalizedID := strings.TrimSpace(agentInstanceID)
	if normalizedID == "" {
		return nil, false
	}

	for i := range w.AgentMCPAccess {
		entry := w.AgentMCPAccess[i]
		if strings.EqualFold(strings.TrimSpace(entry.AgentInstanceID), normalizedID) {
			copy := entry
			if len(entry.EnabledBindingIDs) > 0 {
				copy.EnabledBindingIDs = append([]string{}, entry.EnabledBindingIDs...)
			}
			return &copy, true
		}
	}

	return nil, false
}

// ListAgentMCPAccess returns a copy of all per-agent-instance MCP access rules.
func (w *Workspace) ListAgentMCPAccess() []AgentMCPAccess {
	w.mu.RLock()
	defer w.mu.RUnlock()

	if len(w.AgentMCPAccess) == 0 {
		return nil
	}

	out := make([]AgentMCPAccess, len(w.AgentMCPAccess))
	for i := range w.AgentMCPAccess {
		out[i] = w.AgentMCPAccess[i]
		if len(w.AgentMCPAccess[i].EnabledBindingIDs) > 0 {
			out[i].EnabledBindingIDs = append([]string{}, w.AgentMCPAccess[i].EnabledBindingIDs...)
		}
	}
	return out
}

// SetAgentMCPAccess creates or updates the MCP access rule for an agent instance.
func (w *Workspace) SetAgentMCPAccess(entry AgentMCPAccess) error {
	w.mu.Lock()
	defer w.mu.Unlock()

	entry.AgentInstanceID = strings.TrimSpace(entry.AgentInstanceID)
	if entry.AgentInstanceID == "" {
		return fmt.Errorf("agent instance ID is required")
	}
	entry.EnabledBindingIDs = dedupeNormalizedValues(entry.EnabledBindingIDs)
	entry.UpdatedAt = time.Now()

	for i := range w.AgentMCPAccess {
		if strings.EqualFold(strings.TrimSpace(w.AgentMCPAccess[i].AgentInstanceID), entry.AgentInstanceID) {
			w.AgentMCPAccess[i] = cloneAccessEntry(entry)
			w.UpdatedAt = entry.UpdatedAt
			return nil
		}
	}

	w.AgentMCPAccess = append(w.AgentMCPAccess, cloneAccessEntry(entry))
	w.UpdatedAt = entry.UpdatedAt
	return nil
}

// DeleteAgentMCPAccess removes the MCP access rule for an agent instance.
func (w *Workspace) DeleteAgentMCPAccess(agentInstanceID string) error {
	w.mu.Lock()
	defer w.mu.Unlock()

	normalizedID := strings.TrimSpace(agentInstanceID)
	if normalizedID == "" {
		return fmt.Errorf("agent instance ID is required")
	}

	for i := range w.AgentMCPAccess {
		if strings.EqualFold(strings.TrimSpace(w.AgentMCPAccess[i].AgentInstanceID), normalizedID) {
			w.AgentMCPAccess = append(w.AgentMCPAccess[:i], w.AgentMCPAccess[i+1:]...)
			w.UpdatedAt = time.Now()
			return nil
		}
	}

	return fmt.Errorf("agent MCP access %s not found in workspace", agentInstanceID)
}

func cloneBinding(binding MCPBinding) MCPBinding {
	copy := binding
	if len(binding.Scope) > 0 {
		copy.Scope = cloneInterfaceMap(binding.Scope)
	}
	if len(binding.Config) > 0 {
		copy.Config = cloneInterfaceMap(binding.Config)
	}
	if len(binding.ToolOverrides) > 0 {
		copy.ToolOverrides = cloneSideEffectMap(binding.ToolOverrides)
	}
	copy.EnabledDeleteTools = cloneStringSlice(binding.EnabledDeleteTools)
	copy.ChatReadMarks = cloneStringSlice(binding.ChatReadMarks)
	copy.AllowedTools = normalizeAllowedTools(cloneStringSlice(binding.AllowedTools))
	copy.CapabilityMappings = NormalizeCapabilityMappings(CloneCapabilityMappings(binding.CapabilityMappings))
	return copy
}

func cloneSideEffectMap(src map[string]SideEffect) map[string]SideEffect {
	if len(src) == 0 {
		return nil
	}
	out := make(map[string]SideEffect, len(src))
	for k, v := range src {
		out[k] = v
	}
	return out
}

func cloneAccessEntry(entry AgentMCPAccess) AgentMCPAccess {
	copy := entry
	if len(entry.EnabledBindingIDs) > 0 {
		copy.EnabledBindingIDs = append([]string{}, entry.EnabledBindingIDs...)
	}
	return copy
}

func cloneInterfaceMap(src map[string]any) map[string]any {
	if len(src) == 0 {
		return nil
	}
	data, err := json.Marshal(src)
	if err != nil {
		// Fallback to shallow copy if marshalling fails
		out := make(map[string]any, len(src))
		for key, value := range src {
			out[key] = value
		}
		return out
	}
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		return nil
	}
	return out
}

func dedupeNormalizedValues(values []string) []string {
	if len(values) == 0 {
		return nil
	}
	out := make([]string, 0, len(values))
	seen := make(map[string]struct{}, len(values))
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			continue
		}
		key := strings.ToLower(trimmed)
		if _, exists := seen[key]; exists {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}

func removeNormalizedValue(values []string, target string) []string {
	if len(values) == 0 {
		return nil
	}
	normalizedTarget := strings.ToLower(strings.TrimSpace(target))
	out := make([]string, 0, len(values))
	for _, value := range values {
		if strings.ToLower(strings.TrimSpace(value)) == normalizedTarget {
			continue
		}
		out = append(out, value)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}
