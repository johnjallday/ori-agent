package server

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/assistantsetup"
	"github.com/johnjallday/ori-agent/internal/awayreview"
	"github.com/johnjallday/ori-agent/internal/backuprecovery"
	"github.com/johnjallday/ori-agent/internal/blueprintintake"
	"github.com/johnjallday/ori-agent/internal/cliagent"
	"github.com/johnjallday/ori-agent/internal/continuityprep"
	"github.com/johnjallday/ori-agent/internal/externalmemory"
	"github.com/johnjallday/ori-agent/internal/featureflags"
	"github.com/johnjallday/ori-agent/internal/filejanitor"
	"github.com/johnjallday/ori-agent/internal/filesearch"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/platform"
	"github.com/johnjallday/ori-agent/internal/privateservices"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/setupjourney"
	"github.com/johnjallday/ori-agent/internal/store"
	web "github.com/johnjallday/ori-agent/internal/web"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspaceapp"
	"github.com/johnjallday/ori-agent/internal/workspaceplan"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
	"github.com/johnjallday/ori-agent/internal/workspaceupdates"
)

// Server holds all the dependencies and state for the HTTP server
// Dependencies are organized into domain-specific facades to reduce coupling
type Server struct {
	// Domain facades (grouped dependencies) - PUBLIC API
	Core        *CoreSystemFacade
	Storage     *StorageSystemFacade
	Workflow    *WorkflowSystemFacade
	Integration *IntegrationSystemFacade
	UI          *UISystemFacade
	Handlers    *HandlerFacade

	desktopOpener platform.DesktopOpener
	fileSearch    *filesearch.Service
	away          *awayreview.Service
	workspaceApps *workspaceapp.Handler

	// Hosted instances share the lease's process-lifetime gate. Remaining
	// writers, child ownership and pre-start apply still block a Lifecycle.
	resetWork  *resetstate.WorkGate
	resetLease *resetstate.Lease
	// shutdownWorkWait bounds how long Shutdown lets admitted work finish;
	// zero means shutdownAdmittedWorkWait. Tests shorten it.
	shutdownWorkWait time.Duration

	// workspacePlanAuto drives approved automatic Plans. Its loops are not
	// owned by any request, so shutdown has to stop them explicitly or a
	// closing process keeps dispatching work.
	workspacePlanAuto        *workspaceplan.AutoRunner
	fileJanitorAutomation    *filejanitor.Automation
	workspaceUpdates         *workspaceupdates.Service
	backupRecoveryService    *backuprecovery.Service
	blueprintReintake        *blueprintintake.ReintakeAutomation
	assistantSetupRetries    *assistantsetup.RetryRunner
	workspaceSurfaceServices *workspacesurface.ServiceManager
	workspaceFileStore       *workspace.FileStore
	// continuityWorker keeps each local workspace folder's portable
	// checkpoint current. Stopped before stores close.
	continuityWorker       *continuityprep.Worker
	projectTemplateCatalog projecttemplates.RuntimeCatalog
	setupJourneyStore      *setupjourney.SQLiteStore
	// setupJourneys lets the assistant's reviewed-integration reader name an
	// installed plugin's own guided setup and say whether it is finished.
	setupJourneys *setupjourney.Service
	// folderPaths lets the assistant answer a folder path written in the chat
	// with a card to explore or link it; nil when no selection store is wired.
	folderPaths agenthttp.FolderPaths
	// reviewedReleases finds and verifies reviewed releases. Blueprint recovery
	// uses it to install a reviewed Home provider; nil when plugins are off.
	reviewedReleases *reviewedIntegrationUpdates
	// externalMemory syncs other agents' memory into the read-only mirror once
	// the server is serving, then daily. Stopped on shutdown.
	externalMemory *externalmemory.Runner
	// memoryContext renders each workspace's memory into the context files
	// the CLIs read; it follows memory writes once the server is serving.
	memoryContext *workspace.MemoryContextWriter

	shutdownOnce      sync.Once
	shutdownErr       error
	shutdownFinalOnce sync.Once
	shutdownFinalErr  error
	resetCloseOnce    sync.Once
	resetCloseErr     error
}

func (s *Server) resolvedDesktopOpener() platform.DesktopOpener {
	if s != nil && s.desktopOpener != nil {
		return s.desktopOpener
	}
	return platform.NativeDesktopOpener{}
}

// New creates and initializes a new Server with all dependencies using the ServerBuilder.
func New() (*Server, error) {
	return NewWithResetLease(nil)
}

// NewWithResetLease is used by process hosts after BeforeStores. It does not
// enable destructive reset: writer coverage and pre-start apply are incomplete.
func NewWithResetLease(lease *resetstate.Lease) (*Server, error) {
	builder, err := NewServerBuilderWithResetLease(lease)
	if err != nil {
		return nil, err
	}
	return builder.Build()
}

// Handler returns the configured HTTP handler with all routes.
//
// It has no request guard: it is for in-process callers (tests, the UI smoke
// check). Anything that serves a socket must go through HTTPServer, which puts
// the guard in front (see listenerHandler).
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	registerRoutes(mux, s)

	// Apply middleware chain: SecurityHeaders -> ErrorRecovery -> CORS -> admission -> routes
	handler := orihttp.Chain(
		orihttp.SecurityHeaders(),
		orihttp.ErrorRecovery(),
	)(s.CORSMiddleware(s.resetAdmissionMiddleware(mux)))

	return handler
}

// Start starts background services (task executor, etc.)
func (s *Server) Start() {
	release, err := enterResetRuntime(s.resetLease, s.resetWork)
	if err != nil {
		if s.resetLease != nil && !errors.Is(err, resetstate.ErrWorkFenced) {
			// Constructors already ran. A newly changed root or recovery record
			// cannot leave HTTP writers open while background startup is refused.
			s.resetLease.MarkUncertain()
		}
		return
	}
	defer release()

	s.cleanupStaleWorkspaceManagerAgents()

	if s.Handlers != nil && s.Handlers.Plugin != nil {
		s.Handlers.Plugin.UpdateChecker().Start(0)
	}
	if s.Workflow != nil {
		s.Workflow.Start()
	}
	if s.continuityWorker != nil {
		s.continuityWorker.Start()
	}
	if s.workspaceUpdates != nil {
		s.workspaceUpdates.Start()
	}
	if s.externalMemory != nil {
		s.externalMemory.Start()
	}
	if s.memoryContext != nil {
		workspace.SetMemoryWriteObserver(s.memoryContext.Render)
	}
}

// cleanupStaleWorkspaceManagerAgents removes leftover workspace-manager agents
// that were auto-created by the legacy system. These agents are identified by
// having the "workspace-manager" metadata tag. Agents that carried the retired
// "type": "workspace-manager" value get that tag from the store's load-time
// strip migration, so they are still found here.
func (s *Server) cleanupStaleWorkspaceManagerAgents() {
	if s.Storage == nil || s.Storage.AgentStore == nil {
		return
	}

	agentStore := s.Storage.AgentStore
	for _, name := range agentStore.ListAgents() {
		ag, ok := agentStore.GetAgent(name)
		if !ok || ag == nil {
			continue
		}
		if !isStaleWorkspaceManagerAgent(ag) {
			continue
		}
		if err := agentStore.DeleteAgent(name); err != nil {
			logger.Warn("Failed to delete stale workspace-manager agent", logger.Fields{
				"agent": name,
				"error": err,
			})
		} else {
			logger.Info("Deleted stale workspace-manager agent", logger.Fields{
				"agent": name,
			})
		}
	}
}

func isStaleWorkspaceManagerAgent(ag *agent.Agent) bool {
	if ag == nil {
		return false
	}
	if ag.Metadata != nil {
		for _, tag := range ag.Metadata.Tags {
			if strings.EqualFold(strings.TrimSpace(tag), "workspace-manager") {
				return true
			}
		}
	}
	return false
}

// shutdownAdmittedWorkWait bounds how long Shutdown waits for work the reset
// gate admitted. The writers that matter finish in milliseconds; the bound is
// for a stuck provider call, which must not hold Quit.
const shutdownAdmittedWorkWait = 10 * time.Second

var errAdmittedWorkStillRunning = errors.New("admitted work was still running when shutdown stopped waiting")

// Shutdown gracefully shuts down background services. It deliberately leaves
// the shared stores open for the menubar's same-process Stop/Start behavior.
func (s *Server) Shutdown() {
	if err := s.shutdownBackground(context.Background()); err != nil {
		logger.Warn("Background service shutdown was incomplete", logger.Fields{"error": err})
	}
}

func (s *Server) shutdownBackground(ctx context.Context) error {
	if s.away != nil {
		s.away.Close()
	}
	if s.fileSearch != nil {
		s.fileSearch.Close()
	}
	// Join update bookkeeping before closing any store. A timed-out stop stays
	// retryable and keeps its lifetime permit; reset cannot mistake it for idle.
	if s.workspaceUpdates != nil {
		drainCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		err := s.workspaceUpdates.Stop(drainCtx)
		cancel()
		if err != nil {
			return err
		}
	}
	// Retryable, before once-only closure: an ambiguous metadata child/request
	// retains ownership and must never have stores or the process lease closed
	// behind it. No new backup request is admitted once Close begins.
	if s.backupRecoveryService != nil {
		drainCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		err := s.backupRecoveryService.Close(drainCtx)
		cancel()
		if err != nil {
			if s.resetLease != nil {
				s.resetLease.MarkUncertain()
			}
			return err
		}
	}
	s.shutdownOnce.Do(func() {
		// Stop plugin source checks before workspace plugin services. A check may
		// be waiting on the manager operation gate while a service mutation completes.
		if s.Handlers != nil && s.Handlers.Plugin != nil {
			s.Handlers.Plugin.UpdateChecker().Stop()
		}

		// Checkpoint preparation reads every domain store; stop it before any.
		if s.continuityWorker != nil {
			s.continuityWorker.Stop()
		}
		if s.externalMemory != nil {
			s.externalMemory.Stop()
		}
		if s.memoryContext != nil {
			workspace.SetMemoryWriteObserver(nil)
		}
		// Learning's event worker can own a bounded provider call independently
		// of the review request. Cancel and join it before stores close.
		if s.Handlers != nil && s.Handlers.LearningMissions != nil {
			s.Handlers.LearningMissions.milestones.Stop()
		}
		// Automatic plans dispatch through the task machinery, so stop them first.
		if s.workspacePlanAuto != nil {
			s.workspacePlanAuto.Stop()
		}
		if s.assistantSetupRetries != nil {
			s.assistantSetupRetries.Close()
		}
		if s.blueprintReintake != nil {
			s.blueprintReintake.Stop()
		}
		if s.fileJanitorAutomation != nil {
			s.fileJanitorAutomation.Stop()
		}
		if s.Workflow != nil {
			s.Workflow.Shutdown()
		}
		if s.workspaceSurfaceServices != nil {
			s.shutdownErr = errors.Join(s.shutdownErr, s.workspaceSurfaceServices.Shutdown())
		}
		if s.Handlers != nil && s.Handlers.SessionFiles != nil {
			if watcher := s.Handlers.SessionFiles.Watcher(); watcher != nil {
				s.shutdownErr = errors.Join(s.shutdownErr, watcher.Close())
			}
		}
		if s.Storage != nil && s.Storage.LocationManager != nil {
			s.Storage.LocationManager.Stop()
		}

	})
	if s.shutdownErr != nil {
		return s.shutdownErr
	}
	// Do not cache a timed-out join inside sync.Once. Dependency closure is a
	// separate once-only phase, reached only after a successful, retryable join.
	if err := s.waitForAdmittedWork(ctx); err != nil {
		return err
	}
	s.shutdownFinalOnce.Do(func() {
		// The helper can only call back through fenced ordinary HTTP, but ask it
		// to exit before destructive application anyway.
		s.shutdownFinalErr = errors.Join(s.shutdownFinalErr, workspace.ShutdownFolderPicker(ctx))

		if s.Core != nil && s.Core.Gateway != nil {
			s.shutdownFinalErr = errors.Join(s.shutdownFinalErr, s.Core.Gateway.Shutdown(ctx))
		}
	})
	return s.shutdownFinalErr
}

// waitForAdmittedWork joins finite work the reset gate admitted, bounded by
// shutdownWorkWait. It waits without fencing: the gate is shared with the
// process lease and with the next hosted instance, and there is no unfence. On
// the reset path the fence already proved the gate idle, so this returns at
// once; an unwired gate is untracked and returns at once too.
func (s *Server) waitForAdmittedWork(ctx context.Context) error {
	if s.resetWork == nil {
		return nil
	}
	wait := s.shutdownWorkWait
	if wait <= 0 {
		wait = shutdownAdmittedWorkWait
	}
	ctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	if err := s.resetWork.WaitIdle(ctx); err != nil {
		return errors.Join(errAdmittedWorkStillRunning, err)
	}
	return nil
}

// HTTPServer returns a fully configured http.Server. addr is where the server
// is meant to listen even when the caller serves a listener it bound earlier:
// a loopback addr makes the request guard refuse every other peer, so a
// pre-bound wildcard socket still answers this computer only.
//
// Background services (task executor, schedulers, directory sync) start from
// the returned server's BaseContext hook rather than here, because BaseContext
// fires once the listener is open and about to accept. Starting them here
// instead meant the first batch of tasks began executing while the port was
// still closed: work ran, spent tokens, and touched files before the user
// could load the UI to see or cancel any of it. Deferring to BaseContext keeps
// the ordering honest for both entry points — cmd/server, which serves from a
// goroutine, and the menubar controller, which blocks on ListenAndServe and so
// could not have reordered the calls itself.
func (s *Server) HTTPServer(addr string) *http.Server {
	var startOnce sync.Once

	return &http.Server{
		Addr:              addr,
		Handler:           s.listenerHandler(addr),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      6 * time.Minute,
		IdleTimeout:       90 * time.Second,
		BaseContext: func(net.Listener) context.Context {
			// Serve calls this once per listener before accepting. Start in a
			// goroutine so a slow workspace scan can't stall the accept loop;
			// the Once guards a server that is served more than once.
			startOnce.Do(func() { go s.Start() })
			return context.Background()
		},
	}
}

func (s *Server) privateCapabilitiesSnapshot() privateservices.Capabilities {
	if s == nil || s.Integration == nil || s.Integration.PrivateServices == nil {
		return privateservices.NoopClient{}.Capabilities()
	}
	return s.Integration.PrivateServices.Capabilities()
}

func resolveDefaultPageAgentName(storage *StorageSystemFacade) string {
	if storage == nil {
		return ""
	}
	if agent, found := storage.GetAgentByName("Ori"); found && agent != nil {
		return "Ori"
	}
	names := storage.ListAgents()
	if len(names) == 0 {
		return ""
	}
	return strings.TrimSpace(names[0])
}

// prepareBasePageData prepares common page data with theme and Assistant context.
func (s *Server) prepareBasePageData(pageName string) web.TemplateData {
	data := web.GetDefaultData()
	data.CurrentPage = pageName
	data.Theme = s.Storage.OnboardingMgr.GetTheme()

	caps := s.privateCapabilitiesSnapshot()
	data.Extra["Web3Enabled"] = caps.Web3Wallet
	data.Extra["MarketplacePaymentsEnabled"] = caps.MarketplacePayments
	data.Extra["TokenPayoutsEnabled"] = caps.TokenPayouts
	data.Extra["EvolutionEnabled"] = featureflags.EvolutionEnabled()

	defaultAgentName := resolveDefaultPageAgentName(s.Storage)
	data.Extra["DefaultAgentName"] = defaultAgentName
	if defaultAgentName != "" {
		if agent, found := s.Storage.GetAgentByName(defaultAgentName); found && agent != nil && agent.Settings.Model != "" {
			data.Model = agent.Settings.Model
		}
	}

	return data
}

// renderAndWritePage renders a template and writes the response
func (s *Server) renderAndWritePage(w http.ResponseWriter, templateName string, data web.TemplateData) {
	html, err := s.UI.TemplateRenderer.RenderTemplate(templateName, data)
	if err != nil {
		logger.Error("Failed to render template", logger.Fields{"template": templateName, "error": err})
		orihttp.InternalError(w, "Internal Server Error")
		return
	}
	orihttp.WriteHTML(w, html)
}

func (s *Server) serveIndex(w http.ResponseWriter, r *http.Request) {
	// Only handle root path, not other paths
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}

	if s.maybeSearchLanding(w, r) {
		return
	}
	// Without a search-first decision the profile lands on Home — first-run
	// onboarding is a pull invitation (the Mission 01 quest-log card), not a
	// forced detour. Starting the mission opens the workspace Map with the
	// unbuilt Personal HQ landmark selected.
	data := s.prepareBasePageData("index")
	if !findArrival(w, r, &data, "") {
		return
	}

	// Inject home-dashboard context: the workspace count still drives the
	// adaptive Home copy (first-visit-feeling placeholder text) for a user
	// who has moved past the HQ setup invitation (skipped, completed, or an
	// established user who never saw it). We compute it server-side so the
	// template can render the correct shell without a flash of empty-state
	// from a client-side fetch.
	workspaceCount := 0
	if s.Storage != nil && s.Storage.WorkspaceStore != nil {
		if ids, err := s.Storage.WorkspaceStore.List(); err == nil {
			workspaceCount = len(ids)
		} else {
			logger.Warn("serveIndex: failed to list workspaces for first-run check", logger.Fields{"err": err})
		}
	}
	data.Extra["WorkspaceCount"] = workspaceCount
	data.Extra["IsFirstRun"] = workspaceCount == 0
	// Keep the command bridge as the home surface under the shared top bar.
	data.Extra["HomeCommandBridge"] = true
	// The Desk rail shows for every user; only the filename features need the
	// local Mac that runs the index.
	localFiles := s.fileSearch != nil && localSearchPage(r)
	data.Extra["FolderSearchReady"] = localFiles && s.folderSearchReady()
	data.Extra["FileSearchAvailable"] = localFiles
	// Files' starting-page control needs the choice as it stands now.
	data.Extra["SearchLanding"] = s.filesStartingPage(localFiles)
	// ?view=tree opens Files; anything else is Map. The cockpit reads the same
	// parameter, so the first paint of the rail and heading already agree.
	data.Extra["HomeViewTree"] = strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("view")), "tree")

	s.renderAndWritePage(w, "index", data)
}

func (s *Server) serveMyNotes(w http.ResponseWriter, r *http.Request) {
	data := s.prepareBasePageData("my-notes")
	data.Extra["FileSearchAvailable"] = s.fileSearch != nil && localSearchPage(r)
	data.Title = "My Notes - Ori Agent"
	s.renderAndWritePage(w, "index", data)
}

func (s *Server) serveAgents(w http.ResponseWriter, r *http.Request) {
	data := s.prepareBasePageData("agents")
	// The roster/stage redesign is the Agents page. The classic dashboard has been
	// retired now that the roster covers its surface (per-agent detail lives on the
	// standalone /agents/{name} page).
	s.renderAndWritePage(w, "agents-roster", data)
}

// serveActionCenter renders the cross-workspace Action Center page. The page
// only depends on the action-center JS module; all data comes from the
// /api/action-center/opportunities endpoints.
func (s *Server) serveActionCenter(w http.ResponseWriter, r *http.Request) {
	data := s.prepareBasePageData("action-center")
	data.Title = "Action Center - Ori Agent"
	data.BrandText = "Ori Agent"
	s.renderAndWritePage(w, "action-center", data)
}

func (s *Server) serveAgentsDetail(w http.ResponseWriter, r *http.Request) {
	data := s.prepareBasePageData("agents")
	data.Title = "Agent Details - Ori Agent"
	data.BrandText = "Ori Agent"
	name, err := url.PathUnescape(strings.TrimPrefix(r.URL.Path, "/agents/"))
	if err == nil {
		data.Extra["IsHiredAssistant"] = s.currentPersonalHQForPage("", name)
	}
	s.renderAndWritePage(w, "agents-detail", data)
}

// isClaudeCodeAgentName reports whether the given agent name refers to the
// built-in Claude Code CLI agent and that backend is currently available.
func (s *Server) isClaudeCodeAgentName(name string) bool {
	if s.Handlers == nil || s.Handlers.CLIAgentRegistry == nil {
		return false
	}
	lower := strings.ToLower(strings.TrimSpace(name))
	if lower != "claude code" && lower != cliagent.BackendClaude {
		return false
	}
	return s.Handlers.CLIAgentRegistry.IsAvailable(cliagent.BackendClaude)
}

// isCodexAgentName reports whether the given agent name refers to the built-in
// Codex CLI agent and that backend is currently available.
func (s *Server) isCodexAgentName(name string) bool {
	if s.Handlers == nil || s.Handlers.CLIAgentRegistry == nil {
		return false
	}
	lower := strings.ToLower(strings.TrimSpace(name))
	if lower != "codex" && lower != cliagent.BackendCodex {
		return false
	}
	return s.Handlers.CLIAgentRegistry.IsAvailable(cliagent.BackendCodex)
}

// serveClaudeAgentDetail serves the dedicated, read-only Claude Code agent page
// that mirrors the user's ~/.claude state.
func (s *Server) serveClaudeAgentDetail(w http.ResponseWriter, _ *http.Request) {
	data := s.prepareBasePageData("agents")
	data.Title = "Claude Code - Ori Agent"
	data.BrandText = "Ori Agent"
	s.renderAndWritePage(w, "agents-claude-detail", data)
}

// serveCodexAgentDetail serves the dedicated, read-only Codex agent page that
// mirrors the user's ~/.codex state.
func (s *Server) serveCodexAgentDetail(w http.ResponseWriter, _ *http.Request) {
	data := s.prepareBasePageData("agents")
	data.Title = "Codex - Ori Agent"
	data.BrandText = "Ori Agent"
	s.renderAndWritePage(w, "agents-codex-detail", data)
}

func (s *Server) serveAgentsEdit(w http.ResponseWriter, r *http.Request) {
	agentName := strings.TrimSpace(r.URL.Query().Get("name"))
	if agentName == "" {
		http.Redirect(w, r, "/agents", http.StatusFound)
		return
	}
	http.Redirect(w, r, "/agents/"+url.PathEscape(agentName), http.StatusFound)
}

func (s *Server) serveAgentsCreate(w http.ResponseWriter, r *http.Request) {
	data := s.prepareBasePageData("agents")
	data.Title = "Create Agent - Ori Agent"
	data.BrandText = "Ori Agent"
	s.renderAndWritePage(w, "agents-create", data)
}

func (s *Server) serveSettings(w http.ResponseWriter, r *http.Request) {
	data := s.prepareBasePageData("settings")

	// Add platform information for system info display
	currentPlatform := platform.DetectPlatform()
	currentPlatformDisplay := platform.GetPlatformDisplayName(currentPlatform)
	data.Extra["CurrentPlatform"] = currentPlatform
	data.Extra["CurrentPlatformDisplay"] = currentPlatformDisplay

	s.renderAndWritePage(w, "settings", data)
}

func (s *Server) serveProfile(w http.ResponseWriter, r *http.Request) {
	data := s.prepareBasePageData("profile")
	data.Title = "Profile - Ori Agent"
	data.BrandText = "Ori Agent"
	s.renderAndWritePage(w, "profile", data)
}

func (s *Server) serveVault(w http.ResponseWriter, r *http.Request) {
	data := s.prepareBasePageData("vault")
	data.Title = "Private Vaults - Ori Agent"
	data.BrandText = "Ori Agent"
	s.renderAndWritePage(w, "vault", data)
}

func (s *Server) serveMCP(w http.ResponseWriter, r *http.Request) {
	data := s.prepareBasePageData("mcp")
	s.renderAndWritePage(w, "mcp", data)
}

func (s *Server) servePlugins(w http.ResponseWriter, r *http.Request) {
	data := s.prepareBasePageData("plugins")
	s.renderAndWritePage(w, "plugins", data)
}

func (s *Server) serveSkills(w http.ResponseWriter, r *http.Request) {
	data := s.prepareBasePageData("skills")
	data.Title = "Skills - Ori Agent"
	data.BrandText = "Ori Agent"
	s.renderAndWritePage(w, "skills", data)
}

func (s *Server) serveTemplates(w http.ResponseWriter, r *http.Request) {
	data := s.prepareBasePageData("templates")
	data.Title = "Templates - Ori Agent"
	data.BrandText = "Ori Agent"
	s.renderAndWritePage(w, "templates", data)
}

func (s *Server) serveModels(w http.ResponseWriter, r *http.Request) {
	data := s.prepareBasePageData("models")
	s.renderAndWritePage(w, "models", data)
}

func (s *Server) serveWorkflows(w http.ResponseWriter, r *http.Request) {
	data := s.prepareBasePageData("workflows")
	data.Title = "Orchestration Skills - Ori Agent"
	data.BrandText = "Ori Agent"
	s.renderAndWritePage(w, "workflows", data)
}

// serveWorkspaces is the permanent compatibility route for the retired
// workspace launcher. Home (`/`) is now the canonical workspace overview, so
// the exact `/workspaces` path redirects there rather than rendering a second
// launcher (PRD FR3).
//
// The whole query string is carried across verbatim (FR4): `view`, `create`,
// `blueprint`, `focus`, and `hq` all keep their meaning on Home, and unrelated
// parameters are preserved rather than silently dropped. The one rewrite is
// the retired `view=cards`, which normalizes to Map here so the redirect
// target is already correct and the client never has to bounce again (FR6).
//
// This is a TEMPORARY redirect (302) for the first stable release so rollback
// stays safe; it becomes permanent after validation. `/workspaces/{id}` and
// every descendant route are untouched — they are handled by
// handleWorkspacesRoutes, which this function never sees (FR7).
func (s *Server) serveWorkspaces(w http.ResponseWriter, r *http.Request) {
	target := url.URL{Path: "/"}
	query := r.URL.Query()
	if view := strings.TrimSpace(strings.ToLower(query.Get("view"))); view != "" {
		// Only `tree` survives as an explicit view; Map is the default and is
		// expressed by the parameter's absence, matching the cockpit's own URL
		// contract (FR26).
		if view == "tree" {
			query.Set("view", "tree")
		} else {
			query.Del("view")
		}
	}
	target.RawQuery = query.Encode()
	http.Redirect(w, r, target.String(), http.StatusFound)
}

type workspacePageIdentity struct {
	ID, Slug string
	// Name is the workspace's name as the page is served, for the tab title.
	Name string
	// SongSetup is a Home created by a reviewed in-place conversion: its Map
	// offers the folder steps, and setting up songs reviews tools, groups and
	// the shared assistant. It opens like every other Home; its songs are
	// listed once, in the Songs dialog.
	SongSetup bool
	// FileTree is a Home whose Files tab is a declared tree: the page opens
	// on Files. It comes from the declaration, never a plugin's name.
	FileTree bool
	// ProjectListEntry is a Home where a page of its own plugin stands in for
	// Ori's button for the project list: the page is drawn without the button
	// instead of learning so from the surface catalog, which waits for every
	// station's status.
	ProjectListEntry     bool
	ManagerSetupRequired bool
	GroupManagerSetup    bool
	HasFilingManagement  bool
}

// resolveWorkspacePageIdentity resolves only the canonical browser slug. It
// deliberately never falls back to Store.Get(token), so UUID bookmarks and
// stale pre-rename slugs return a real 404.
func (s *Server) resolveWorkspacePageIdentity(slug string) (workspacePageIdentity, error) {
	if s == nil || s.Storage == nil || s.Storage.WorkspaceStore == nil || !workspace.IsCanonicalWorkspaceSlug(slug) {
		return workspacePageIdentity{}, workspace.ErrWorkspaceSlugNotFound
	}
	resolver, ok := s.Storage.WorkspaceStore.(workspace.SlugResolver)
	if !ok {
		return workspacePageIdentity{}, workspace.ErrWorkspaceSlugNotFound
	}
	ws, err := resolver.ResolveSlug(slug)
	if err != nil || ws == nil || ws.ID == "" || ws.FolderSlug == "" {
		return workspacePageIdentity{}, workspace.ErrWorkspaceSlugNotFound
	}
	identity := workspacePageIdentity{ID: ws.ID, Slug: ws.FolderSlug, Name: ws.Name}
	if state := ws.GetAssistantProgramState(); state != nil && state.HomeProvider != nil && state.HomeProvider.Valid() && state.ConversionReceipt != "" {
		identity.SongSetup = true
	}
	if s.Handlers != nil && s.Handlers.Session != nil {
		identity.ManagerSetupRequired = s.Handlers.Session.NeedsManagerSetupForVisit(ws)
		identity.GroupManagerSetup = identity.ManagerSetupRequired && ws.Kind == "group"
		// A missing Manager must never prevent stopping existing monitoring.
		identity.HasFilingManagement = ws.HasInstalledCapability(workspace.CapabilityFileJanitor) && !ws.CapabilityWasRemoved(workspace.CapabilityFileJanitor)
		identity.FileTree = s.Handlers.Session.HomeDeclaresFileTree(ws)
	}
	if s.Handlers != nil {
		identity.ProjectListEntry = s.Handlers.WorkspaceSurfaces.HasProjectListEntry(context.Background(), ws)
	}
	return identity, nil
}

func redirectWorkspacePage(w http.ResponseWriter, r *http.Request, workspaceSlug string, segments ...string) {
	parts := []string{"", "workspaces", url.PathEscape(workspaceSlug)}
	for _, segment := range segments {
		if value := strings.TrimSpace(segment); value != "" {
			parts = append(parts, url.PathEscape(value))
		}
	}
	target := url.URL{Path: strings.Join(parts, "/"), RawQuery: r.URL.RawQuery}
	http.Redirect(w, r, target.String(), http.StatusSeeOther)
}

// redirectLegacyAssessmentArrival sends the retired
// /workspaces/{slug}/plans?next=assessment address to the workspace's own
// `?next=assessment` arrival, which opens Give work with the first
// assessment's suggested ticket. Only that exact request is redirected, so
// every other use of the Plans collection address is untouched. It reports
// whether it wrote a response.
func redirectLegacyAssessmentArrival(w http.ResponseWriter, r *http.Request, workspaceSlug string) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	if r.URL.Query().Get("next") != "assessment" {
		return false
	}
	target := url.URL{
		Path:     "/workspaces/" + url.PathEscape(workspaceSlug),
		RawQuery: "next=assessment",
	}
	http.Redirect(w, r, target.String(), http.StatusSeeOther)
	return true
}

// handleWorkspacesRoutes handles all /workspaces/* routes.
func (s *Server) handleWorkspacesRoutes(w http.ResponseWriter, r *http.Request) {
	// Extract path after /workspaces/
	path := strings.TrimPrefix(r.URL.Path, "/workspaces/")
	if path == "" || path == r.URL.Path {
		// No ID provided. Go straight to Home, the canonical overview — routing
		// via /workspaces would only add a second hop to the same place (FR13).
		http.Redirect(w, r, "/", http.StatusSeeOther)
		return
	}

	// Resolve the browser-facing slug once. Every descendant receives the UUID
	// for API/state work and the current slug for page navigation.
	parts := strings.Split(path, "/")
	identity, err := s.resolveWorkspacePageIdentity(parts[0])
	if err != nil {
		http.NotFound(w, r)
		return
	}
	workspaceID := identity.ID
	workspaceSlug := identity.Slug

	// The workspace canvas page is retired: /workspaces/{slug}/canvas is a real
	// 404, by decision. It has to be explicit. Every other unknown descendant
	// falls through to the redirect at the end of this function, which would turn
	// an old bookmark to the canvas into a silent landing on the Overview.
	if len(parts) == 2 && parts[1] == "canvas" {
		http.NotFound(w, r)
		return
	}

	// Serve only setup, including at bookmarked descendant URLs. Reloading
	// after staffing resumes the originally requested destination.
	if identity.ManagerSetupRequired {
		w.Header().Set("Cache-Control", "no-store")
		data := s.prepareBasePageData("workspaces")
		data.Title = "Set up a workspace Manager - Ori Agent"
		data.Extra["WorkspaceID"] = workspaceID
		data.Extra["WorkspaceSlug"] = workspaceSlug
		data.Extra["ManagerSetupRequired"] = true
		data.Extra["GroupManagerSetup"] = identity.GroupManagerSetup
		data.Extra["HasFilingManagement"] = identity.HasFilingManagement
		s.renderAndWritePage(w, "workspace-detail", data)
		return
	}

	// Check if this is a diagnostics route: /workspaces/{id}/diagnostics
	if len(parts) == 2 && parts[1] == "diagnostics" {
		s.serveWorkspaceDiagnostics(w, workspaceID, workspaceSlug)
		return
	}

	// Check if this is a task route: /workspaces/{id}/task/{taskId}
	if len(parts) == 3 && parts[1] == "task" && strings.TrimSpace(parts[2]) != "" {
		s.serveWorkspaceTask(w, workspaceID, workspaceSlug, parts[2])
		return
	}

	// Check if this is a workspace run route: /workspaces/{id}/runs/{runId}
	if len(parts) == 3 && parts[1] == "runs" && strings.TrimSpace(parts[2]) != "" {
		s.serveWorkspaceRun(w, workspaceID, workspaceSlug, parts[2])
		return
	}

	// Workspace-scoped agent detail: /workspaces/{id}/agents/{name}. Workspace-
	// local agents live only in the workspace config.json (not the global agent
	// store), so this is their detail home rather than /agents/<name>.
	if len(parts) == 3 && parts[1] == "agents" && strings.TrimSpace(parts[2]) != "" {
		agentName, err := url.PathUnescape(parts[2])
		if err != nil {
			agentName = parts[2]
		}
		s.serveWorkspaceAgentDetail(w, workspaceID, workspaceSlug, agentName)
		return
	}

	// Workspace Plans: /workspaces/{id}/plans[/{planId}].
	//
	// These two routes are canonical. Task detail, Run detail, and chat all
	// deep-link here rather than rendering their own Plan editor, so there is
	// exactly one surface where a Plan can be reviewed, edited, and approved
	// (PRD FR-145, FR-148, FR-149).
	//
	// A malformed descendant path falls through to the workspace rather than
	// rendering an empty Plan page for an ID that was never valid.
	if len(parts) >= 2 && parts[1] == "plans" {
		if len(parts) == 2 {
			// A finished assessment used to link here to start a Plan from its
			// suggestion. That bookmark keeps working: it arrives where the
			// suggestion now opens, in the workspace's Give work dialog. Nothing
			// is created by arriving.
			if redirectLegacyAssessmentArrival(w, r, workspaceSlug) {
				return
			}
			s.serveWorkspacePlans(w, workspaceID, workspaceSlug)
			return
		}
		if len(parts) == 3 && strings.TrimSpace(parts[2]) != "" {
			s.serveWorkspacePlan(w, workspaceID, workspaceSlug, parts[2])
			return
		}
		redirectWorkspacePage(w, r, workspaceSlug, "plans")
		return
	}

	// Assistant Program: one canonical shared-roster and learning surface.
	if len(parts) == 2 && parts[1] == "assistant" {
		s.serveWorkspaceAssistant(w, workspaceID, workspaceSlug)
		return
	}

	// A resource workspace's catalog. The page reads the
	// catalog API; a workspace without a catalog shows that it has none.
	if len(parts) == 2 && parts[1] == "catalog" {
		s.serveWorkspaceCatalog(w, workspaceID, workspaceSlug)
		return
	}

	// Workspace notes app: /workspaces/{id}/notes[/noteId].
	if len(parts) >= 2 && parts[1] == "notes" {
		if len(parts) == 2 {
			s.serveWorkspaceNotesPage(w, workspaceID, workspaceSlug, "")
			return
		}
		if len(parts) == 3 && strings.TrimSpace(parts[2]) != "" {
			s.serveWorkspaceNotesPage(w, workspaceID, workspaceSlug, parts[2])
			return
		}
		redirectWorkspacePage(w, r, workspaceSlug, "notes")
		return
	}

	// If just /workspaces/{id}, serve the workspace detail page
	if len(parts) == 1 {
		if r.Method == http.MethodGet && r.URL.Query().Get("station") == "second-brain" && s.currentPersonalHQForPage(workspaceID, "") {
			http.Redirect(w, r, "/my-notes", http.StatusFound)
			return
		}
		s.serveWorkspaceDetail(w, r, identity)
		return
	}

	// Malformed descendants return to the current workspace without discarding
	// route state carried in the query string.
	redirectWorkspacePage(w, r, workspaceSlug)
}

func (s *Server) serveWorkspaceNotesPage(w http.ResponseWriter, workspaceID, workspaceSlug, noteID string) {
	data := s.prepareBasePageData("workspaces")
	data.Title = "Workspace Notes - Ori Agent"
	data.BrandText = "Ori Agent"
	data.Extra["WorkspaceID"] = workspaceID
	data.Extra["WorkspaceSlug"] = workspaceSlug
	data.Extra["NoteID"] = noteID
	data.Extra["NotePageMode"] = "workspace"
	s.renderAndWritePage(w, "note-page", data)
}

// handleNotesPageRoute serves the focused `/notes/<id>` page. API endpoints
// under /api/notes/* are routed separately in routes.go.
func (s *Server) handleNotesPageRoute(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/notes/")
	if path == "" || path == r.URL.Path {
		http.Redirect(w, r, "/", http.StatusSeeOther)
		return
	}
	parts := strings.Split(path, "/")
	noteID := strings.TrimSpace(parts[0])
	if noteID == "" {
		http.Redirect(w, r, "/", http.StatusSeeOther)
		return
	}
	s.serveFocusedNotePage(w, noteID)
}

func (s *Server) serveFocusedNotePage(w http.ResponseWriter, noteID string) {
	data := s.prepareBasePageData("workspaces")
	data.Title = "Note - Ori Agent"
	data.BrandText = "Ori Agent"
	data.Extra["WorkspaceID"] = ""
	data.Extra["WorkspaceSlug"] = ""
	data.Extra["NoteID"] = noteID
	data.Extra["NotePageMode"] = "focused"
	s.renderAndWritePage(w, "note-page", data)
}

// serveWorkspaceAssistant renders a generic assistant-program contribution.
// The page loads the immutable declaration through the workspace API; no
// plugin-specific markup or product vocabulary is compiled into the host.
func (s *Server) serveWorkspaceAssistant(w http.ResponseWriter, workspaceID, workspaceSlug string) {
	data := s.prepareBasePageData("workspaces")
	data.Title = "Assistant - Ori Agent"
	data.BrandText = "Ori Agent"
	data.Extra["WorkspaceID"] = workspaceID
	data.Extra["WorkspaceSlug"] = workspaceSlug
	s.renderAndWritePage(w, "workspace-assistant", data)
}

// serveWorkspaceCatalog renders a resource workspace's catalog. Every word
// about its resources comes from the catalog API and the provider's
// declaration; the host compiles in no product vocabulary.
func (s *Server) serveWorkspaceCatalog(w http.ResponseWriter, workspaceID, workspaceSlug string) {
	data := s.prepareBasePageData("workspaces")
	data.Title = "Catalog - Ori Agent"
	data.BrandText = "Ori Agent"
	data.Extra["WorkspaceID"] = workspaceID
	data.Extra["WorkspaceSlug"] = workspaceSlug
	s.renderAndWritePage(w, "workspace-catalog", data)
}

// serveWorkspacePlans renders the canonical Plans destination for a workspace:
// the Active and History lists of the plans it already has (FR-145, FR-146).
// It offers no way to start a new one; the Plan API behind it is unchanged.
func (s *Server) serveWorkspacePlans(w http.ResponseWriter, workspaceID, workspaceSlug string) {
	data := s.prepareBasePageData("workspaces")
	data.Title = "Plans - Ori Agent"
	data.BrandText = "Ori Agent"
	data.Extra["WorkspaceID"] = workspaceID
	data.Extra["WorkspaceSlug"] = workspaceSlug
	s.renderAndWritePage(w, "workspace-plans", data)
}

// serveWorkspacePlan renders one Plan's canonical detail route. The page loads
// the Plan through the workspace-scoped API, so a Plan ID from another
// workspace renders "not found" rather than another workspace's content
// (FR-163, FR-167).
func (s *Server) serveWorkspacePlan(w http.ResponseWriter, workspaceID, workspaceSlug, planID string) {
	data := s.prepareBasePageData("workspaces")
	data.Title = "Plan - Ori Agent"
	data.BrandText = "Ori Agent"
	data.Extra["WorkspaceID"] = workspaceID
	data.Extra["WorkspaceSlug"] = workspaceSlug
	data.Extra["PlanID"] = planID
	s.renderAndWritePage(w, "workspace-plan", data)
}

// workspaceDetailTitle is the browser tab's title for a workspace's page,
// groups and Bases included: its name first, so several open pages can be told
// apart. The page template escapes it; the page keeps it in step after a rename
// (workspaceTabTitle in workspace-detail.js).
func workspaceDetailTitle(name string) string {
	if name = strings.TrimSpace(name); name == "" {
		return "Workspace - Ori Agent"
	}
	return name + " - Ori Agent"
}

// serveWorkspaceDetail renders the workspace detail page for every workspace
// kind. Groups render the same page as concrete workspaces; the page itself
// shows group-specific UI (header badge, Members panel) based on the loaded
// workspace's kind.
func (s *Server) serveWorkspaceDetail(w http.ResponseWriter, r *http.Request, identity workspacePageIdentity) {
	workspaceID, workspaceSlug := identity.ID, identity.Slug
	data := s.prepareBasePageData("workspaces")
	data.Title = workspaceDetailTitle(identity.Name)
	data.BrandText = "Ori Agent"
	data.Extra["WorkspaceID"] = workspaceID
	data.Extra["WorkspaceSlug"] = workspaceSlug
	data.Extra["FileTree"] = identity.FileTree
	data.Extra["ProjectListEntry"] = identity.ProjectListEntry
	data.Extra["SongSetup"] = identity.SongSetup
	if !findArrival(w, r, &data, workspaceID) {
		return
	}
	data.Extra["FileSearchAvailable"] = s.fileSearch != nil && localSearchPage(r)
	data.Extra["FolderSearchReady"] = s.fileSearch != nil && localSearchPage(r) && s.folderSearchReady()
	isHQ := s.currentPersonalHQForPage(workspaceID, "")
	data.Extra["IsPersonalHQ"] = isHQ
	if isHQ {
		data.Extra["HQFirstVisit"] = s.currentHQFirstVisitForPage(workspaceID)
	}
	s.renderAndWritePage(w, "workspace-detail", data)
}

// serveWorkspaceAgentDetail renders the detail page for a workspace-scoped
// agent (an entry/manager agent defined in the workspace's config.json). These
// agents are not registered in the global agent store, so they have no
// /agents/<name> page; this workspace-scoped route is their home.
func (s *Server) serveWorkspaceAgentDetail(w http.ResponseWriter, workspaceID, workspaceSlug, agentName string) {
	data := s.prepareBasePageData("workspaces")
	data.Title = "Workspace Agent - Ori Agent"
	data.BrandText = "Ori Agent"
	data.Extra["WorkspaceID"] = workspaceID
	data.Extra["WorkspaceSlug"] = workspaceSlug
	data.Extra["AgentName"] = agentName
	data.Extra["IsPersonalHQEntry"] = s.currentPersonalHQForPage(workspaceID, agentName)
	s.renderAndWritePage(w, "workspace-agent-detail", data)
}

func (s *Server) serveWorkspaceDiagnostics(w http.ResponseWriter, workspaceID, workspaceSlug string) {
	data := s.prepareBasePageData("workspaces")
	data.Title = "Workspace Diagnostics - Ori Agent"
	data.BrandText = "Ori Agent"
	data.Extra["WorkspaceID"] = workspaceID
	data.Extra["WorkspaceSlug"] = workspaceSlug
	s.renderAndWritePage(w, "workspace-diagnostics", data)
}

func (s *Server) serveWorkspaceTask(w http.ResponseWriter, workspaceID, workspaceSlug, taskID string) {
	data := s.prepareBasePageData("workspaces")
	data.Title = "Runs - Ori Agent"
	data.BrandText = "Ori Agent"
	data.Extra["WorkspaceID"] = workspaceID
	data.Extra["WorkspaceSlug"] = workspaceSlug
	data.Extra["TaskID"] = taskID
	s.renderAndWritePage(w, "workspace-task", data)
}

func (s *Server) serveWorkspaceRun(w http.ResponseWriter, workspaceID, workspaceSlug, runID string) {
	data := s.prepareBasePageData("workspaces")
	data.Title = "Run - Ori Agent"
	data.BrandText = "Ori Agent"
	data.Extra["WorkspaceID"] = workspaceID
	data.Extra["WorkspaceSlug"] = workspaceSlug
	data.Extra["RunID"] = runID
	s.renderAndWritePage(w, "workspace-run", data)
}

// servePersonalize redirects to the consolidated "About You" profile page,
// which now hosts the personalization sections. The standalone /personalize
// page was retired; this keeps old links and bookmarks working.
func (s *Server) servePersonalize(w http.ResponseWriter, r *http.Request) {
	http.Redirect(w, r, "/profile", http.StatusMovedPermanently)
}

func (s *Server) serveUsage(w http.ResponseWriter, r *http.Request) {
	data := s.prepareBasePageData("usage")
	data.Title = "Usage & Cost Tracking - Ori Agent"
	data.BrandText = "Ori Agent"
	s.renderAndWritePage(w, "usage", data)
}

func (s *Server) serveReview(w http.ResponseWriter, r *http.Request) {
	data := s.prepareBasePageData("review")
	data.Title = "Conversation Review - Ori Agent"
	data.BrandText = "Ori Agent"
	s.renderAndWritePage(w, "review", data)
}

func (s *Server) serveStaticFile(w http.ResponseWriter, r *http.Request) {
	path := "static" + r.URL.Path

	content, err := web.Static.ReadFile(path)
	if err != nil {
		http.NotFound(w, r)
		return
	}

	switch {
	case strings.HasSuffix(path, ".css"):
		w.Header().Set("Content-Type", "text/css")
	case strings.HasSuffix(path, ".js"):
		w.Header().Set("Content-Type", "application/javascript")
	case strings.HasSuffix(path, ".svg"):
		w.Header().Set("Content-Type", "image/svg+xml")
	case strings.HasSuffix(path, ".html"):
		w.Header().Set("Content-Type", "text/html")
	case strings.HasSuffix(path, ".json"):
		w.Header().Set("Content-Type", "application/json")
	case strings.HasSuffix(path, ".woff2"):
		w.Header().Set("Content-Type", "font/woff2")
	default:
		w.Header().Set("Content-Type", "application/octet-stream")
	}

	// Embedded assets are immutable for the life of the process and only change
	// when the binary is rebuilt. Allow the browser to cache them but always
	// revalidate against a content-hash ETag, so we serve cheap 304s instead of
	// re-downloading (and re-parsing) megabytes of JS/CSS on every page load,
	// while never risking a stale asset after an update.
	etag := staticETag(path, content)
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "public, max-age=0, must-revalidate")

	if match := r.Header.Get("If-None-Match"); match != "" {
		if match == "*" || strings.Contains(match, etag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
	}

	orihttp.WriteBytes(w, content)
}

func (s *Server) serveFavicon(w http.ResponseWriter, r *http.Request) {
	content, err := web.Static.ReadFile("static/favicon.svg")
	if err != nil {
		// Fallback to filesystem for local dev scenarios where embedded assets
		// might not include the favicon.
		content, err = os.ReadFile("assets/favicon.svg")
		if err != nil {
			logger.Error("Failed to read favicon", logger.Fields{"err": err})
			http.NotFound(w, r)
			return
		}
	}

	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.NotFound(w, r)
		return
	}

	w.Header().Set("Content-Type", "image/svg+xml")
	w.Header().Set("Cache-Control", "public, max-age=86400") // Cache for 1 day
	orihttp.WriteBytes(w, content)
}

func (s *Server) serveAgentFiles(w http.ResponseWriter, r *http.Request) {
	// Redirect /agents/ to /agents (agents dashboard)
	if r.URL.Path == "/agents/" {
		http.Redirect(w, r, "/agents", http.StatusMovedPermanently)
		return
	}

	// Check if this is a clean agent detail URL: /agents/{agent-name}
	// (not a file request like /agents/{agent-name}/config.json)
	pathAfterAgents := strings.TrimPrefix(r.URL.Path, "/agents/")
	if !strings.Contains(pathAfterAgents, "/") && !strings.Contains(pathAfterAgents, ".") && pathAfterAgents != "" {
		// This is a request for /agents/{agent-name} - serve the agent detail page.
		// The Claude Code CLI agent gets its own dedicated read-only page.
		agentName, err := url.PathUnescape(pathAfterAgents)
		if err != nil {
			agentName = pathAfterAgents
		}
		if s.isClaudeCodeAgentName(agentName) {
			s.serveClaudeAgentDetail(w, r)
			return
		}
		if s.isCodexAgentName(agentName) {
			s.serveCodexAgentDetail(w, r)
			return
		}
		s.serveAgentsDetail(w, r)
		return
	}

	// Serve files from the agents directory
	// URL format: /agents/<agent-name>/agent_settings.json
	path := strings.TrimPrefix(r.URL.Path, "/")

	// Security: prevent directory traversal
	// Clean the path and validate it's within the agents directory
	cleanPath := filepath.Clean(path)

	// Ensure path doesn't contain traversal sequences
	if strings.Contains(cleanPath, "..") {
		orihttp.BadRequest(w, "Invalid path")
		// Verify path starts with "agents/" to prevent access to other directories
		return
	}

	if !strings.HasPrefix(cleanPath, "agents/") && !strings.HasPrefix(cleanPath, "agents\\") {
		orihttp.BadRequest(w, "Invalid path")
		// Resolve to absolute path and verify it's still within the agents directory
		return
	}

	absPath, err := filepath.Abs(cleanPath)
	if err != nil {
		orihttp.BadRequest(w, "Invalid path")
		return
	}

	agentsDir, err := filepath.Abs("agents")
	if err != nil {
		orihttp.InternalError(w, "Internal server error")
		// Final check: ensure resolved path is within agents directory
		return
	}

	if !strings.HasPrefix(absPath, agentsDir+string(filepath.Separator)) {
		orihttp.BadRequest(w, "Invalid path")
		return
	}

	content, err := os.ReadFile(cleanPath)
	if err != nil {
		http.NotFound(w, r)
		return
	}

	// Set content type based on file extension
	if strings.HasSuffix(path, ".json") {
		w.Header().Set("Content-Type", "application/json")
	} else {
		w.Header().Set("Content-Type", "application/octet-stream")
	}

	w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Expires", "0")
	orihttp.WriteBytes(w, content)
}

// serveAvatarFiles serves an uploaded agent image. The filename leads to the
// agent whose appearance names it, and that agent's folder is read; the shared
// data-dir folder is the fallback. A missing file is a 404, and the page then
// shows the generated appearance without the agent being rewritten.
func (s *Server) serveAvatarFiles(w http.ResponseWriter, r *http.Request) {
	filename := strings.TrimPrefix(r.URL.Path, "/avatars/")
	if filename == "" || filename == r.URL.Path {
		http.NotFound(w, r)
		return
	}

	// Security: prevent directory traversal
	filename = filepath.Clean(filename)
	if strings.Contains(filename, "..") || strings.Contains(filename, "/") || strings.Contains(filename, "\\") {
		orihttp.BadRequest(w, "Invalid path")
		return
	}

	// Only image files are ever served: an agent's folder also holds its
	// definition, which a hand-edited appearance must not be able to name.
	var agents store.Store
	if s.Storage != nil {
		agents = s.Storage.AgentStore
	}
	var content []byte
	var ok bool
	query, queryErr := url.ParseQuery(r.URL.RawQuery)
	if queryErr != nil {
		orihttp.BadRequest(w, "Invalid image scope")
		return
	}
	workspaceID, scoped := query["studio_id"]
	profile, named := query["agent"]
	if scoped || named {
		// A scoped request never falls back to a same-named global image, even
		// when the local definition, byte payload or private owner is unavailable.
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			orihttp.MethodNotAllowed(w)
			return
		}
		if len(workspaceID) != 1 || workspaceID[0] == "" || len(profile) != 1 || profile[0] == "" {
			orihttp.BadRequest(w, "Workspace and profile are required")
			return
		}
		if s.Storage != nil {
			if reader, supported := s.Storage.WorkspaceStore.(workspace.WorkspaceAppearanceReader); supported {
				var err error
				content, err = reader.ReadWorkspaceAppearance(r.Context(), workspaceID[0], profile[0], filename)
				ok = err == nil
			}
		}
	} else {
		content, ok = agenthttp.ReadAvatarFile(agents, filename)
	}
	if !ok {
		http.NotFound(w, r)
		return
	}

	// Set content type based on extension
	ext := strings.ToLower(filepath.Ext(filename))
	switch ext {
	case ".png":
		w.Header().Set("Content-Type", "image/png")
	case ".jpg", ".jpeg":
		w.Header().Set("Content-Type", "image/jpeg")
	case ".gif":
		w.Header().Set("Content-Type", "image/gif")
	case ".webp":
		w.Header().Set("Content-Type", "image/webp")
	default:
		w.Header().Set("Content-Type", "application/octet-stream")
	}

	w.Header().Set("X-Content-Type-Options", "nosniff")
	if scoped || named {
		// These are private workspace content, not global catalog assets.
		w.Header().Set("Cache-Control", "private, no-store")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=3600")
	}
	if r.Method != http.MethodHead {
		orihttp.WriteBytes(w, content)
	}
}

// HTTPServerWrapper wraps http.Server to provide graceful shutdown capabilities
type HTTPServerWrapper struct {
	Server *http.Server
}

// Shutdown gracefully shuts down the HTTP server
func (w *HTTPServerWrapper) Shutdown(ctx context.Context) error {
	if w.Server == nil {
		return nil
	}
	return w.Server.Shutdown(ctx)
}
