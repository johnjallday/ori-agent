package workspace

import (
	"context"
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspacecontinuity"
)

const (
	retiredFolderGrant   = "retired-folder-grant"
	retiredLegacyInstall = "retired-legacy-install"
)

// NeedsFilingRetirement avoids decoding large binding and Toolbox columns on
// ordinary session reads and when no folder grant could be restored.
func (w *Workspace) NeedsFilingRetirement(disk *Workspace) bool {
	for _, c := range w.InstalledCapabilities {
		if retiredInstall(c) && c.Active() {
			return true
		}
	}
	if disk != nil && disk.ID == w.ID {
		for _, c := range disk.InstalledCapabilities {
			if retiredInstall(c) && len(c.RetiredGrants) > 0 {
				return true
			}
		}
	}
	return false
}

// RetireFiling runs before normalization can discard conflicting ownership
// records. Never complete a pending setup or inspect the person's files.
func (w *Workspace) RetireFiling() bool {
	changed := false
	var revoked []CapabilityResource
	for _, c := range w.InstalledCapabilities {
		if !retiredInstall(c) || !c.Active() || c.Version < 1 {
			continue
		}
		for _, r := range c.OwnedResources {
			if w.revokeFilingGrant(r) {
				revoked = append(revoked, r)
			}
		}
	}
	// Collect before clearing any ownership records: two interrupted installs
	// can share the same resource. Normalization keeps the first tombstone.
	for i := range w.InstalledCapabilities {
		c := &w.InstalledCapabilities[i]
		if !retiredInstall(*c) {
			continue
		}
		if c.Active() {
			changed = true
			if normalizeInstallSource(c.Source) == InstallSourceLegacyMigration && !slices.ContainsFunc(c.OwnedResources, func(r CapabilityResource) bool { return normalizeResourceKind(r.Kind) == ResourceMCPBinding }) {
				c.Source = retiredLegacyInstall
			}
			at := w.UpdatedAt
			c.RemovedAt = &at
			// A partial mirror may carry a conflicting exclusive claim. Keep
			// the shared veto even though this install can never act again.
			c.OwnedResources = slices.DeleteFunc(c.OwnedResources, func(r CapabilityResource) bool { return !r.Shared })
		}
		for _, grant := range revoked {
			recordRevocation(c, grant)
		}
	}
	return changed
}

func recordRevocation(c *InstalledCapability, r CapabilityResource) {
	r.Kind, r.ID = normalizeResourceKind(r.Kind), strings.TrimSpace(r.ID)
	if r.Kind == ResourceMCPBinding {
		// Even an already missing binding must not switch the workspace back
		// to implicit write access on a retained link.
		c.Source = retiredFolderGrant
	}
	if !slices.ContainsFunc(c.RetiredGrants, func(old CapabilityResource) bool { return sameGrant(old, r) }) {
		c.RetiredGrants = append(c.RetiredGrants, r)
	}
}

// RetireFilingFrom applies only missing revocations from the same workspace's
// folder mirror. An unrelated save must not combine the folder tombstone with
// SQLite's pre-retirement bindings. Existing negative receipts are not replayed
// against later, independently approved resources using the same ID.
func (w *Workspace) RetireFilingFrom(disk *Workspace) bool {
	if disk == nil || disk.ID != w.ID || w.ID == "" {
		return false
	}
	changed := false
	for _, saved := range disk.InstalledCapabilities {
		if !retiredInstall(saved) || saved.Active() || saved.Version < 1 || len(saved.RetiredGrants) == 0 {
			continue
		}
		if capabilitiesMissing(w) {
			// Adding just the tombstone would mask other missing capabilities
			// during portable-state restoration on the next save.
			w.InstalledCapabilities = CloneInstalledCapabilities(disk.InstalledCapabilities)
			for i := range w.InstalledCapabilities {
				w.InstalledCapabilities[i].RetiredGrants = nil
			}
			changed = true
		}
		i := slices.IndexFunc(w.InstalledCapabilities, func(c InstalledCapability) bool {
			return NormalizeCapabilityID(c.ID) == NormalizeCapabilityID(saved.ID)
		})
		if i < 0 {
			copy := saved.Clone()
			copy.RetiredGrants = nil
			w.InstalledCapabilities = append(w.InstalledCapabilities, copy)
			i = len(w.InstalledCapabilities) - 1
			changed = true
		}
		c := &w.InstalledCapabilities[i]
		if !retiredInstall(*c) {
			continue
		}
		for _, r := range saved.RetiredGrants {
			if !slices.ContainsFunc(c.RetiredGrants, func(old CapabilityResource) bool { return sameGrant(old, r) }) && w.revokeFilingGrant(r) {
				recordRevocation(c, r)
				changed = true
			}
		}
	}
	return changed
}

func sameGrant(a, b CapabilityResource) bool {
	return normalizeResourceKind(a.Kind) == normalizeResourceKind(b.Kind) && strings.EqualFold(strings.TrimSpace(a.ID), strings.TrimSpace(b.ID))
}

func (w *Workspace) revokeFilingGrant(r CapabilityResource) bool {
	if !r.Valid() || r.Shared {
		return false
	}
	for _, c := range w.InstalledCapabilities {
		for _, other := range c.OwnedResources {
			if sameGrant(other, r) && (other.Shared || !retiredInstall(c)) {
				return false
			}
		}
	}
	id := strings.TrimSpace(r.ID)
	matches := func(other string) bool { return strings.EqualFold(strings.TrimSpace(other), id) }
	switch normalizeResourceKind(r.Kind) {
	case ResourceMCPBinding:
		index := -1
		for i, b := range w.MCPBindings {
			if !matches(b.ID) {
				continue
			}
			if index >= 0 || b.ManagedFiles || len(linkedFolderGrants(b)) != 0 {
				return false
			}
			index = i
		}
		if index >= 0 {
			w.MCPBindings = slices.Delete(w.MCPBindings, index, index+1)
		}
		for j := range w.AgentMCPAccess {
			a := &w.AgentMCPAccess[j]
			a.EnabledBindingIDs = removeNormalizedValue(a.EnabledBindingIDs, id)
		}
		// Remove only this binding from every resolvable recipe, including
		// pinned versions. Otherwise a missing required connection blocks goals
		// and a later ID reuse silently inherits the previous assignment.
		remove := func(ref ToolboxMCPRef) bool { return matches(ref.BindingID) }
		for i := range w.Toolboxes {
			box := &w.Toolboxes[i]
			box.MCPBindings = slices.DeleteFunc(box.MCPBindings, remove)
			for j := range box.History {
				pinned := &box.History[j]
				pinned.MCPBindings = slices.DeleteFunc(pinned.MCPBindings, remove)
			}
		}
	case ResourceDirectoryReference:
		if w.retainedReference(id) {
			return false
		}
		for _, ref := range w.DirectoryReferences {
			if ref.ID == id && ref.Purpose != "" {
				return false
			}
		}
		w.DirectoryReferences = slices.DeleteFunc(w.DirectoryReferences, func(ref DirectoryReference) bool { return ref.ID == id })
	case ResourceSkillBinding:
		w.SkillBindings = slices.DeleteFunc(w.SkillBindings, func(b SkillBinding) bool { return b.ID == id })
		for j := range w.AgentSkillAccess {
			a := &w.AgentSkillAccess[j]
			a.EnabledBindingIDs = removeNormalizedValue(a.EnabledBindingIDs, id)
		}
	default:
		return false
	}
	return true
}

// The original backfill recorded an install, not resource IDs. Use only the
// complete, confirmed workspace-local settings + reference + exact old read
// policy as evidence. The reference itself may have predated setup; keep it.
func (w *Workspace) retireLegacyFiling(folder string) {
	for i := range w.InstalledCapabilities {
		c := &w.InstalledCapabilities[i]
		if !retiredInstall(*c) || c.Active() || c.Source != retiredLegacyInstall {
			continue
		}
		data, err := workspacecontinuity.ReadCanonicalFile(context.Background(), folder, "downloads-janitor/settings.json", 1<<20)
		var settings struct {
			WorkspaceID string    `json:"workspace_id"`
			ReferenceID string    `json:"directory_reference_id"`
			RootID      string    `json:"root_id"`
			Path        string    `json:"root_path"`
			Completed   time.Time `json:"setup_completed_at"`
			Revoked     time.Time `json:"access_revoked_at"`
			Conflict    string    `json:"root_conflict_workspace_id"`
		}
		if err != nil || json.Unmarshal(data, &settings) != nil || settings.WorkspaceID != w.ID || settings.RootID == "" || settings.ReferenceID == "" || settings.Completed.IsZero() || !settings.Revoked.IsZero() || settings.Conflict != "" || !filepath.IsAbs(settings.Path) {
			return
		}
		ref, err := w.GetDirectoryReference(settings.ReferenceID)
		if err != nil || ref.WorkspaceID != w.ID || ref.Purpose != "" || ref.Path != settings.Path {
			return
		}
		var binding *MCPBinding
		for j := range w.MCPBindings {
			if strings.EqualFold(strings.TrimSpace(w.MCPBindings[j].Alias), "downloads_janitor_root") {
				if binding != nil {
					return
				}
				binding = &w.MCPBindings[j]
			}
		}
		if binding == nil || binding.ServerName != "filesystem" || binding.DefaultSideEffect != SideEffectRead || len(binding.Config) != 1 || len(binding.Scope) != 0 || !slices.Equal(binding.AllowedTools, []string{"list_directory", "list_directory_with_sizes", "search_files", "get_file_info"}) {
			return
		}
		roots, err := json.Marshal(binding.Config["roots"])
		var paths []string
		if err != nil || json.Unmarshal(roots, &paths) != nil || len(paths) != 1 || paths[0] != settings.Path {
			return
		}
		r := CapabilityResource{Kind: ResourceMCPBinding, ID: binding.ID}
		if w.revokeFilingGrant(r) {
			recordRevocation(c, r)
		}
	}
}

func retiredInstall(c InstalledCapability) bool {
	if c.Owner != nil {
		return false
	}
	switch NormalizeCapabilityID(c.ID) {
	case CapabilityFileJanitor, "downloads-janitor":
		return true
	}
	return false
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
