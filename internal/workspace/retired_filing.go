package workspace

import (
	"slices"
	"strings"
)

// RetireFiling runs on a freshly decoded workspace, before normalization can
// discard conflicting ownership records. A pending grant wrote its resources
// and their ownership in the same workspace update; neither a setup journal
// nor a familiar folder name, binding alias or agent name proves ownership.
// This projection requires no writes, folder probes, or running Manager. A
// later ordinary save persists the tombstone and revoked grants together.
func (w *Workspace) RetireFiling() {
	for i := range w.InstalledCapabilities {
		c := &w.InstalledCapabilities[i]
		if !retiredInstall(*c) || !c.Active() {
			continue
		}
		for _, r := range c.OwnedResources {
			if !r.Valid() || r.Shared || c.Version < 1 || !w.exclusiveFilingResource(r) {
				continue
			}
			id := strings.TrimSpace(r.ID)
			switch normalizeResourceKind(r.Kind) {
			case ResourceMCPBinding:
				binding, found := w.GetMCPBinding(id)
				if found && (binding.ManagedFiles || len(linkedFolderGrants(*binding)) != 0) {
					continue
				}
				// Even an already missing binding must not switch the workspace
				// back to implicit write access on a retained link.
				c.Source = retiredFolderGrant
				w.MCPBindings = slices.DeleteFunc(w.MCPBindings, func(b MCPBinding) bool { return b.ID == id })
				for j := range w.AgentMCPAccess {
					a := &w.AgentMCPAccess[j]
					a.EnabledBindingIDs = removeNormalizedValue(a.EnabledBindingIDs, id)
				}
			case ResourceDirectoryReference:
				if !w.retainedReference(id) {
					w.DirectoryReferences = slices.DeleteFunc(w.DirectoryReferences, func(ref DirectoryReference) bool {
						return ref.ID == id && ref.Purpose == ""
					})
				}
			case ResourceSkillBinding:
				w.SkillBindings = slices.DeleteFunc(w.SkillBindings, func(b SkillBinding) bool { return b.ID == id })
				for j := range w.AgentSkillAccess {
					a := &w.AgentSkillAccess[j]
					a.EnabledBindingIDs = removeNormalizedValue(a.EnabledBindingIDs, id)
				}
			}
		}
		// This is a deterministic projection, not a user uninstall. Do not
		// advance workspace timestamps or create new history on every read.
		at := w.UpdatedAt
		c.RemovedAt = &at
		c.OwnedResources = nil
	}
}

func retiredInstall(c InstalledCapability) bool {
	if c.Owner != nil {
		return false
	}
	switch NormalizeCapabilityID(c.ID) {
	case "file-janitor", "downloads-janitor":
		return true
	}
	return false
}

func (w *Workspace) exclusiveFilingResource(r CapabilityResource) bool {
	for _, c := range w.InstalledCapabilities {
		for _, other := range c.OwnedResources {
			if normalizeResourceKind(other.Kind) == normalizeResourceKind(r.Kind) && strings.EqualFold(strings.TrimSpace(other.ID), strings.TrimSpace(r.ID)) &&
				(other.Shared || !retiredInstall(c)) {
				return false
			}
		}
	}
	return true
}

func (w *Workspace) retainedReference(id string) bool {
	if id == w.AnchorDirectoryReferenceID() {
		return true
	}
	for _, key := range primaryDirectoryKeys {
		if w.SharedData[key] == id {
			return true
		}
	}
	if locator, err := GetProjectEntryLocator(w.SharedData); err == nil && locator != nil && locator.DirectoryReferenceID == id {
		return true
	}
	for _, b := range w.MCPBindings {
		if _, linked := linkedFolderGrants(b)[id]; linked {
			return true
		}
	}
	return false
}

const retiredFolderGrant = "retired-folder-grant"

// The implicit filesystem connection grants all tools over all ordinary
// references. Do not create it (or carry its roots onto a new explicit link)
// merely because retirement removed the last explicit connection.
func (w *Workspace) allowsImplicitFilesystem() bool {
	if w.IsAnchored() {
		return false
	}
	w.mu.RLock()
	defer w.mu.RUnlock()
	for _, c := range w.InstalledCapabilities {
		if retiredInstall(c) && !c.Active() && c.Source == retiredFolderGrant {
			return false
		}
	}
	return true
}
