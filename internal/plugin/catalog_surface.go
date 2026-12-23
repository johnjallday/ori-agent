package plugin

import (
	"path"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// A catalog's pop-up is registered under its plugin owner with this fixed
// capability and surface, so its qualified key is
// "plugin:<plugin>:resource-catalog:main". A manifest may not also declare a
// capability with this id, which keeps the key from colliding.
const (
	CatalogSurfaceCapabilityID = "resource-catalog"
	CatalogSurfaceID           = "main"

	// maxCatalogSurfaceLabelRunes keeps the label short enough for a button in
	// the catalog page's row of actions.
	maxCatalogSurfaceLabelRunes = 40
	maxCatalogSurfaceOperations = 32
)

// ContributedCatalogSurface is the one pop-up a plugin's resource catalog may
// open. Ori offers it on the catalog page of every workspace bound to that
// catalog, and nowhere else.
//
// It is a key of its own beside `resource_catalog`, not a field inside it: Ori
// keeps a copy of the catalog declaration in the workspace's own folder with
// each inspection, and a pop-up must leave nothing there. It is not a
// capability either: nobody attaches it, it has no runtime to set up, and it
// is never offered to an agent.
type ContributedCatalogSurface struct {
	// Label is the button's text and the pop-up's title.
	Label       string            `json:"label"`
	Description string            `json:"description,omitempty"`
	Icon        ContributionIcon  `json:"icon"`
	EntryAsset  string            `json:"entry_asset"`
	Modal       ContributionModal `json:"modal"`
	// ServiceID and Operations are the plugin's own operations the pop-up may
	// call. None may need a confirmation.
	ServiceID  string   `json:"service_id"`
	Operations []string `json:"operations"`
}

// PublicCatalogSurface is the executable-free projection used by list and
// preview APIs.
type PublicCatalogSurface struct {
	Label       string            `json:"label"`
	Description string            `json:"description,omitempty"`
	Icon        ContributionIcon  `json:"icon"`
	Modal       ContributionModal `json:"modal"`
}

// validateCatalogSurface requires a pop-up to belong to a declared resource
// catalog and to call only operations of one of the contribution's services.
func validateCatalogSurface(c *SurfaceContribution, services map[string]*ContributedService) error {
	surface := c.CatalogSurface
	if surface == nil {
		return nil
	}
	const component = "resource_catalog_surface"
	if len(strings.TrimSpace(string(c.ResourceCatalog))) == 0 {
		return contributionError(CodeContributionInvalid, component, "resource_catalog", "a catalog pop-up requires a resource_catalog", nil)
	}
	for _, capability := range c.Capabilities {
		if capability.ID == CatalogSurfaceCapabilityID {
			return contributionError(CodeComponentDuplicate, component, "capabilities", "a manifest with a catalog pop-up cannot also declare a capability named resource-catalog", nil)
		}
	}
	if invalidText(surface.Label, maxCatalogSurfaceLabelRunes*utf8.UTFMax, false) || utf8.RuneCountInString(surface.Label) > maxCatalogSurfaceLabelRunes || invalidText(surface.Description, 500, true) {
		return contributionError(CodeContributionInvalid, component, "display", "a catalog pop-up needs a label of 1-40 characters of plain text, with no space at either end", nil)
	}
	if !safeContributionPath(surface.EntryAsset) || path.Ext(surface.EntryAsset) != ".html" {
		return contributionError(CodeAssetPathInvalid, component, "entry_asset", "entry asset must be a safe relative HTML path", nil)
	}
	if surface.Icon.Kind != "host" || !canonicalIDValue(surface.Icon.Value) {
		return contributionError(CodeContributionInvalid, component, "icon", "host icon token is invalid", nil)
	}
	if surface.Modal.Width < 320 || surface.Modal.Width > 1600 || surface.Modal.Height < 240 || surface.Modal.Height > 1200 {
		return contributionError(CodeContributionInvalid, component, "modal", "modal dimensions are invalid", nil)
	}
	service := services[surface.ServiceID]
	if service == nil {
		return contributionError(CodeComponentUnknown, component, "service_id", "a catalog pop-up references an unknown service", nil)
	}
	if len(surface.Operations) == 0 || len(surface.Operations) > maxCatalogSurfaceOperations {
		return contributionError(CodeContributionInvalid, component, "operations", "a catalog pop-up needs 1-32 operations", nil)
	}
	policies := make(map[string]string, len(service.Operations))
	for _, operation := range service.Operations {
		policies[operation.ID] = operation.Policy
	}
	seen := make(map[string]struct{}, len(surface.Operations))
	for _, operationID := range surface.Operations {
		policy, exists := policies[operationID]
		if !exists {
			return contributionError(CodeComponentUnknown, component, "operations", "a catalog pop-up operation is not one of its service's operations", nil)
		}
		if _, duplicate := seen[operationID]; duplicate {
			return contributionError(CodeComponentDuplicate, component, "operations", "a catalog pop-up operation is listed twice", nil)
		}
		seen[operationID] = struct{}{}
		if policy == string(workspacesurface.PolicyConfirmationRequired) {
			return contributionError(CodeOperationPolicyInvalid, component, "operations", "a catalog pop-up may not call an operation that needs a confirmation", nil)
		}
	}
	return nil
}

// IsCatalogSurface reports whether a registered surface is a plugin's catalog
// pop-up. No capability surface can use this placement, so it can only come
// from a `resource_catalog_surface` declaration. Which workspaces may open it
// is resourcecatalog.Service.ServesStudio's decision, never a capability's.
func IsCatalogSurface(surface workspacesurface.RegisteredSurface) bool {
	return surface.Owner.Kind == workspacesurface.OwnerPlugin &&
		surface.Surface.Placement == workspacesurface.PlacementResourceCatalog
}

// catalogSurfaceRegistration returns the inert capability and trusted binding
// for an installed plugin's catalog pop-up. The binding is omitted when the
// artifact is nil, exactly as for its capability surfaces.
func (l *SurfaceLifecycle) catalogSurfaceRegistration(installed InstalledPlugin, owner workspacesurface.Owner, service ContributedService, artifact *ResolvedArtifact) (workspacesurface.Capability, *workspacesurface.Binding) {
	declared := installed.WorkspaceSurfaces.CatalogSurface
	capability := workspacesurface.Capability{
		ID: CatalogSurfaceCapabilityID, Version: 1,
		Display: workspacesurface.Display{Name: declared.Label, Description: declared.Description},
		Surfaces: []workspacesurface.Surface{{
			ID: CatalogSurfaceID, Label: declared.Label, Description: declared.Description,
			Icon:      workspacesurface.Icon{Kind: declared.Icon.Kind, Value: declared.Icon.Value},
			Placement: workspacesurface.PlacementResourceCatalog,
			Modal:     workspacesurface.Modal{Width: declared.Modal.Width, Height: declared.Modal.Height},
			// The host reads the list again while the pop-up is open, so a
			// plugin switched off elsewhere takes it down. It has no status of
			// its own to read, so listing it never starts the plugin's service.
			Polling:      workspacesurface.Polling{MapSeconds: 60, OpenSeconds: 5},
			CloseEnabled: true,
			OperationIDs: append([]string(nil), declared.Operations...),
		}},
	}
	if artifact == nil {
		return capability, nil
	}
	contributed := make(map[string]ContributedOperation, len(service.Operations))
	for _, operation := range service.Operations {
		contributed[operation.ID] = operation
	}
	operations := make(map[string]workspacesurface.Operation, len(declared.Operations))
	for _, operationID := range declared.Operations {
		operations[operationID] = runtimeOperation(contributed[operationID])
	}
	return capability, &workspacesurface.Binding{
		CapabilityID: CatalogSurfaceCapabilityID, SurfaceID: CatalogSurfaceID,
		AssetRoot: installed.InstallDir, AssetVersion: installed.ComponentFingerprint,
		EntryAsset: declared.EntryAsset, Operations: operations,
		Runtime: &serviceRuntime{manager: l.services, spec: workspacesurface.ServiceSpec{
			PluginID: owner.ID, PluginGeneration: owner.Generation, ServiceID: service.ID,
			Command: artifact.ManagedPath, Args: append([]string(nil), service.Entrypoint.Args...),
			MaxConcurrency: 8, StartupTimeout: 10 * time.Second, ShutdownTimeout: 5 * time.Second,
		}},
	}
}
