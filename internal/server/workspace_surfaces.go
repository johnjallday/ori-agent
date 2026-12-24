package server

import (
	"context"
	"path/filepath"

	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/outsidefetch"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/pluginkeys"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacedashboard"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
	"github.com/johnjallday/ori-agent/internal/workspacesurfacehttp"
)

func trustedWorkspaceProjectEntry(root string, ws *workspace.Workspace) string {
	resolved, err := workspace.ResolveProjectEntry(ws, root)
	if err != nil {
		return ""
	}
	return resolved.AbsolutePath
}

// wireWorkspaceSurfaces constructs one process-wide registry and one generic
// authenticated HTTP boundary. Contributions enter only through the installed
// plugin lifecycle; the server has no plugin-specific fixture or route branch.
func (b *ServerBuilder) wireWorkspaceSurfaces() {
	if b == nil || b.workspaceStore == nil {
		return
	}
	registry := workspacesurface.NewRegistry()
	services := workspacesurface.NewServiceManager(nil)
	services.SetAdmissionGate(b.resetWork)

	attachments := workspacesurfacehttp.AttachmentCheckerFunc(func(_ context.Context, workspaceID string, surface workspacesurface.RegisteredSurface) bool {
		if b.pluginHandler == nil || surface.Owner.Kind != workspacesurface.OwnerPlugin {
			return false
		}
		ws, err := b.workspaceStore.Get(workspaceID)
		if err != nil || ws == nil {
			return false
		}
		if plugin.IsDashboardSurface(surface) {
			// A plugin dashboard has its own attachment rule: the plugin's Home,
			// or a workspace carrying one of its capabilities.
			if !plugin.DashboardAttachedTo(ws, surface.Owner.ID) {
				return false
			}
		} else if plugin.IsCatalogSurface(surface) {
			// So does a catalog's pop-up: a workspace bound to that plugin's
			// catalog now. Nothing about it is recorded on the workspace.
			if b.sessionHandler == nil || !b.sessionHandler.ResourceCatalogs().ServesStudio(ws, surface.Owner.ID) {
				return false
			}
		} else {
			record, attached := ws.GetInstalledCapability(surface.Capability.ID)
			if !attached || record.Owner == nil || !record.Owner.MatchesPlugin(surface.Owner.ID) {
				return false
			}
		}
		installed, err := b.pluginHandler.Manager().List()
		if err != nil {
			return false
		}
		for _, candidate := range installed {
			if candidate.Name == surface.Owner.ID && candidate.Enabled && candidate.Generation == surface.Owner.Generation {
				return true
			}
		}
		return false
	})
	contextForOwner := func(workspaceID, pluginID string) workspacesurface.WorkspaceContext {
		root := ""
		projectEntry := ""
		if b.workspaceFileStore != nil {
			if resolved, err := b.workspaceFileStore.GetFolderPath(workspaceID); err == nil {
				root = filepath.Clean(resolved)
			}
		}
		var projectWorkspace *workspace.Workspace
		if b.workspaceStore != nil {
			projectWorkspace, _ = b.workspaceStore.Get(workspaceID)
		}
		// Project files and their containing root are one authority. Prefer the
		// same FileStore snapshot that supplied root so an eventually consistent
		// catalog/cache cannot erase freshly-created template provenance from a
		// service invocation context.
		if b.workspaceFileStore != nil {
			if stored, err := b.workspaceFileStore.Get(workspaceID); err == nil && stored != nil {
				projectWorkspace = stored
			}
		}
		projectEntry = trustedWorkspaceProjectEntry(root, projectWorkspace)
		return workspacesurface.WorkspaceContext{
			WorkspaceID: workspaceID, WorkspaceRoot: root, ProjectEntry: projectEntry,
			PluginDataRoot: filepath.Join(config.DefaultDataDir(), "plugins", "state", pluginID),
		}
	}
	contexts := workspacesurfacehttp.ContextResolverFunc(func(_ context.Context, workspaceID string, surface workspacesurface.RegisteredSurface) (workspacesurface.WorkspaceContext, error) {
		return contextForOwner(workspaceID, surface.Owner.ID), nil
	})
	b.workspaceSurfaceRegistry = registry
	b.workspaceSurfaceServices = services
	b.workspaceSurfaceHandler = workspacesurfacehttp.NewHandler(registry, b.workspaceStore, b.userProvider, attachments, contexts)
	b.workspaceSurfaceHandler.SetAgentRuntimeService(b.runtimeCapabilityService)
	state := workspacesurface.NewStateStore(filepath.Join(config.DefaultDataDir(), "plugins", "state"))
	b.workspaceSurfaceHandler.SetStateStore(state)

	// One read-only dashboard runtime serves user dashboards and plugin
	// dashboards alike, so a plugin's data groups reuse exactly the reads a
	// user dashboard has rather than a copy of them.
	//
	// It reads through the same narrow note/session summary adapter the task
	// prompt uses, which returns identity and titles rather than bodies or
	// transcripts, and a Home's library through its metadata-only Query.
	// Nothing here can reach the vault or agent prompts.
	var (
		notes    workspacedashboard.NoteReader
		sessions workspacedashboard.SessionReader
	)
	if b.sessionStore != nil {
		adapter := session.NewWorkspaceTaskContextAdapter(b.sessionStore)
		notes, sessions = adapter, adapter
	}
	dashboardData := workspacedashboard.NewRuntime(b.workspaceStore, notes, sessions)
	// A nil handler must stay a nil interface, not a typed nil pointer.
	var packageWords homePackageWords
	if b.sessionHandler != nil {
		packageWords = b.sessionHandler
	}
	dashboardData.SetHomeReader(newDashboardHomeReader(projectlibrary.NewStore(b.workspaceStore), packageWords))

	// User-authored dashboards resolve from each workspace's own folder. They
	// never enter the registry above, so a workspace without one is unaffected.
	if b.workspaceFileStore != nil {
		b.workspaceSurfaceHandler.SetDashboardSource(workspacedashboard.NewSource(
			workspace.NewDashboardStore(b.workspaceFileStore), dashboardData,
		))
	}

	// Plugin install/update/disable/uninstall and request execution share one
	// registry and process manager. Restore trusted inert projections on startup.
	if b.pluginHandler != nil {
		lifecycle := plugin.NewSurfaceLifecycle(registry, services)
		lifecycle.SetCapabilityRegistry(b.workspaceCapabilityRegistry)
		lifecycle.SetRuntimeRegistry(b.runtimeCapabilityRegistry)
		lifecycle.SetRuntimeContextResolver(func(_ context.Context, workspaceID string, owner workspacesurface.Owner) (workspacesurface.WorkspaceContext, error) {
			return contextForOwner(workspaceID, owner.ID), nil
		})
		lifecycle.SetStateStore(state)
		lifecycle.SetDashboardDataRuntime(dashboardData)
		lifecycle.SetProjectStageReader(b.projectStageFor)
		// One fetcher for every dashboard, so the rate limit and reuse cache
		// hold across registrations.
		fetcher := outsidefetch.New()
		// Keys the user gives Ori for those requests live in the vault as
		// Ori-owned records. The fetcher is their only reader, and the
		// Plugins page is where the user adds, replaces and removes them.
		if b.vaultStore != nil {
			keys := pluginkeys.New(b.vaultStore)
			keys.SetDropper(fetcher.DropKey)
			fetcher.SetKeySource(keys)
			b.pluginHandler.SetKeys(keys)
		}
		// The request record lives beside the plugins' own state, in a folder no
		// plugin id can name (ids start with a letter), so Start Fresh removes
		// it with the rest of that state.
		requests := outsidefetch.NewRequestLog(filepath.Join(config.DefaultDataDir(), "plugins", "state", "_outside-requests"))
		fetcher.SetRecorder(requests)
		b.pluginHandler.SetRequestLog(requests)
		lifecycle.SetOutsideFetcher(fetcher)
		lifecycle.SetSessionInvalidator(func(pluginID string, generation uint64) {
			b.workspaceSurfaceHandler.InvalidateOwner(pluginID, generation)
		})
		b.pluginHandler.Manager().SetSurfaceLifecycle(lifecycle)
		// A fill calls an app plugin's filler; its runner looks this up per call.
		b.sheetFillCall = lifecycle.SheetFill
		b.recentProjectsRead = lifecycle.ProjectRecents
		// A Home profile reads facts about a project plugin's own application
		// through that plugin's one declared read-only operation.
		if b.sessionHandler != nil {
			b.sessionHandler.SetHomeProfileFacts(lifecycle.HomeProfileFacts)
			// A resource workspace's catalog reads its project plugin's two
			// declared read-only operations; this computer's grants live in
			// the data directory, never in the workspace folder.
			b.sessionHandler.SetResourceCatalogCall(lifecycle.ResourceCatalogCall)
			b.sessionHandler.SetResourceCatalogDataDir(config.DefaultDataDir())
		}
		installed, err := b.pluginHandler.Manager().List()
		if err != nil {
			logger.Warn("Workspace Surface plugins could not be listed during restore", logger.Fields{"error": err.Error()})
		} else if err := lifecycle.Restore(installed); err != nil {
			logger.Warn("Workspace Surface plugin restore failed closed", logger.Fields{"error": err.Error()})
		}
	}
}
