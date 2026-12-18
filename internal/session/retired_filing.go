package session

import (
	"encoding/json"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// ProjectRetiredFiling covers readers that use the session row directly (e.g.
// detail and import overlap), not just WorkspaceStoreAdapter. Decode only the
// grant columns. Never translate history, tasks or an unreadable column into
// an empty value to clean up a grant.
func (ws *Workspace) ProjectRetiredFiling(disk *workspace.Workspace) (bool, error) {
	if len(ws.InstalledCapabilitiesJSON) == 0 && disk == nil {
		return false, nil
	}
	w := &workspace.Workspace{ID: ws.ID, UpdatedAt: ws.UpdatedAt, SharedData: ws.SharedData}
	if len(ws.InstalledCapabilitiesJSON) != 0 {
		if err := json.Unmarshal(ws.InstalledCapabilitiesJSON, &w.InstalledCapabilities); err != nil {
			return false, err
		}
	}
	if !w.NeedsFilingRetirement(disk) {
		return false, nil
	}
	var toolbox workspaceToolboxState
	columns := []struct {
		raw   *json.RawMessage
		value any
	}{
		{&ws.DirectoryReferencesJSON, &w.DirectoryReferences}, {&ws.MCPBindingsJSON, &w.MCPBindings},
		{&ws.AgentMCPAccessJSON, &w.AgentMCPAccess}, {&ws.SkillBindingsJSON, &w.SkillBindings},
		{&ws.AgentSkillAccessJSON, &w.AgentSkillAccess}, {&ws.ToolboxStateJSON, &toolbox},
	}
	for _, col := range columns {
		if len(*col.raw) > 0 {
			if err := json.Unmarshal(*col.raw, col.value); err != nil {
				return false, err
			}
		}
	}
	w.Toolboxes = toolbox.Toolboxes
	changed := w.RetireFiling()
	if !w.RetireFilingFrom(disk) && !changed {
		return false, nil
	}
	toolbox.Toolboxes = w.Toolboxes
	for _, col := range columns {
		if len(*col.raw) == 0 {
			continue
		}
		data, err := json.Marshal(col.value)
		if err != nil {
			return false, err
		}
		*col.raw = data
	}
	data, err := json.Marshal(w.InstalledCapabilities)
	if err != nil {
		return false, err
	}
	ws.InstalledCapabilitiesJSON = data
	return true, nil
}
