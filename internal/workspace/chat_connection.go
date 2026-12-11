package workspace

import (
	"errors"
	"slices"
	"strings"
)

func (b MCPBinding) legacyAccessAllowed(ids map[string]bool, explicit bool) bool {
	if !explicit {
		return !b.ExplicitAccess
	}
	return ids[strings.ToLower(strings.TrimSpace(b.ID))]
}

// GrantChatConnections updates the access switch and, if assigned, the pinned
// toolbox on a store.Update snapshot. Add only the new refs: rewriting from
// binding IDs would lose tool restrictions on unrelated entries.
func (w *Workspace) GrantChatConnections(instanceID string, bindingIDs []string) error {
	if instanceID == "" || !slices.ContainsFunc(w.GetAgentInstances(), func(i AgentInstance) bool { return i.ID == instanceID }) {
		return errors.New("the chatting agent is no longer in this workspace")
	}
	definition, recipe, assigned, err := w.ResolveAssignedToolbox(instanceID)
	if err != nil {
		return err
	}
	var ids []string
	if assigned {
		for _, ref := range recipe.MCPBindings {
			ids = append(ids, ref.BindingID)
		}
	} else if access, ok := w.GetAgentMCPAccess(instanceID); ok {
		ids = access.EnabledBindingIDs
	} else {
		bs := w.GetMCPBindings()
		for _, b := range bs {
			if !b.ExplicitAccess {
				ids = append(ids, b.ID)
			}
		}
		if b := synthesizeFilesystemBinding(bs, w); b != nil {
			ids = append(ids, b.ID)
		}
	}
	var added []string
	for _, id := range bindingIDs {
		b, ok := w.GetMCPBinding(id)
		if !ok || !b.Enabled || !b.IsRuntimeMCP() {
			return errors.New("a checked connection is no longer available")
		}
		if !slices.Contains(ids, id) {
			ids = append(ids, id)
			added = append(added, id)
		}
	}
	if assigned && len(added) > 0 {
		const actor = "workspace chat"
		target := definition.ID
		if len(instancesAssignedToToolbox(w, target)) > 1 || recipe.Version != definition.Version {
			fork, err := forkToolboxForInstance(w, definition, recipe, instanceID, actor)
			if err != nil {
				return err
			}
			target = fork.ID
		}
		refs := append(slices.Clone(recipe.MCPBindings), rewriteMCPEntries(w, added)...)
		updated, err := w.SaveToolboxVersion(target, recipe.Skills, refs, ToolboxProvenanceLegacyAccessAPI, actor)
		if err != nil {
			return err
		}
		if _, err = w.SetToolboxAssignment(AgentToolboxAssignment{AgentInstanceID: instanceID, ToolboxID: updated.ID, ToolboxVersion: updated.Version, Provenance: ToolboxProvenanceLegacyAccessAPI, Actor: actor}); err != nil {
			return err
		}
	}
	return w.SetAgentMCPAccess(AgentMCPAccess{AgentInstanceID: instanceID, EnabledBindingIDs: ids})
}
