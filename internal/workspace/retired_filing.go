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
	// Visit all grants before clearing any ownership records. A second
	// interrupted install may share a resource recorded by the first.
	var revokedFilesystem bool
	for _, c := range w.InstalledCapabilities {
		if !retiredInstall(c) || !c.Active() {
			continue
		}
		for _, r := range c.OwnedResources {
			if !r.Valid() || r.Shared || c.Version < 1 || !w.exclusiveFilingResource(r) {
				continue
			}
			id := strings.TrimSpace(r.ID)
			switch normalizeResourceKind(r.Kind) {
			case ResourceMCPBinding:
				// Match the runtime's normalized binding IDs, but never use
				// one ownership record to remove two colliding bindings.
				index, ambiguous := w.filingBindingIndex(id)
				if ambiguous {
					continue
				}
				if index >= 0 {
					binding := w.MCPBindings[index]
					if binding.ManagedFiles || len(linkedFolderGrants(binding)) != 0 {
						continue
					}
					w.MCPBindings = slices.Delete(w.MCPBindings, index, index+1)
				}
				// Even an already missing binding must not switch the workspace
				// back to implicit write access on a retained link.
				revokedFilesystem = true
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
	}
	for i := range w.InstalledCapabilities {
		c := &w.InstalledCapabilities[i]
		if !retiredInstall(*c) {
			continue
		}
		// Normalization keeps the first record, even if it was a previous
		// tombstone. The no-implicit-write guard must survive that choice.
		if revokedFilesystem {
			c.Source = retiredFolderGrant
		}
		if !c.Active() {
			continue
		}
		// This is a deterministic projection, not a user uninstall. Do not
		// advance workspace timestamps or create new history on every read.
		at := w.UpdatedAt
		c.RemovedAt = &at
		c.OwnedResources = nil
	}
}

func (w *Workspace) filingBindingIndex(id string) (index int, ambiguous bool) {
	index = -1
	for i, binding := range w.MCPBindings {
		if strings.EqualFold(strings.TrimSpace(binding.ID), id) {
			if index >= 0 {
				return -1, true
			}
			index = i
		}
	}
	return index, false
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
