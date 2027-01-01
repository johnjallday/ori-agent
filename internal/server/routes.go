// Package server provides the HTTP server for the Ori Agent application.
// This file contains all HTTP route registrations organized by domain.
package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	agenthttp "github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/beeperhttp"
	"github.com/johnjallday/ori-agent/internal/filehttp"
	"github.com/johnjallday/ori-agent/internal/fileshttp"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/namesearchhttp"
	"github.com/johnjallday/ori-agent/internal/observe"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/settingsreset"
	"github.com/johnjallday/ori-agent/internal/setupjourneyhttp"
	"github.com/johnjallday/ori-agent/internal/updatehttp"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// registerRoutes registers all HTTP routes for the server, delegating to
// one registration function per domain. Each helper owns exactly the routes
// (and any locally-constructed handlers) for its domain.
func registerRoutes(mux *http.ServeMux, s *Server) {
	s.registerFileSearch(mux)
	if s.workspaceApps != nil {
		mux.Handle("/api/workspace-app", s.workspaceApps)
		mux.HandleFunc("/workspace-app", serveWorkspaceApp)
		mux.HandleFunc("POST "+workspaceRecordPath, s.workspaceApps.Surface)
		mux.HandleFunc("GET /workspace-surface/{workspace}/{view}", s.serveWorkspaceSurface)
		mux.HandleFunc("GET /workspace-surface-assets/{module}", serveWorkspaceSurfaceModule)
	}
	registerHealthRoutes(mux, s)
	registerPageRoutes(mux, s)
	registerStaticAssetRoutes(mux, s)
	registerAgentRoutes(mux, s)
	registerSettingsRoutes(mux, s)
	registerChatRoutes(mux, s)
	registerUpdateRoutes(mux, s)
	registerFileParsingRoutes(mux, s)
	registerOnboardingRoutes(mux, s)
	registerDeviceRoutes(mux, s)
	registerUsageRoutes(mux, s)
	registerModelCategoryRoutes(mux, s)
	registerLocationRoutes(mux, s)
	mux.Handle("POST /api/heading-out", http.NewCrossOriginProtection().Handler(http.HandlerFunc(s.headingOut)))
	registerMCPRoutes(mux, s)
	registerOrchestrationRoutes(mux, s)
	registerSessionRoutes(mux, s)
	registerReviewRoutes(mux, s)
	registerCLIAgentRoutes(mux, s)
	registerWorkspaceRunRoutes(mux, s)
	registerWorkspacePlanRoutes(mux, s)
	registerTicketRoutes(mux, s)
	registerTriggerRoutes(mux, s)
	registerWorkspaceMemoryRoutes(mux, s)
	registerExternalMemoryRoutes(mux, s)
	registerBackupRecoveryRoutes(mux, s)
	registerWorkspaceCapabilityRoutes(mux, s)
	registerWorkspaceSurfaceRoutes(mux, s)
	registerWorkspaceMapRoutes(mux, s)
	registerAgentMapRoutes(mux, s)
	registerRuntimeCapabilityRoutes(mux, s)
	registerSetupWizardRoutes(mux, s)
	registerBlueprintIntakeRoutes(mux, s)
	registerExternalAgentRoutes(mux, s)
	registerSkillsRoutes(mux, s)
	registerPluginRoutes(mux, s)
	registerFolderPickerRoutes(mux, s)
	registerWorkspaceRuntimeRoutes(mux, s)
	registerActionCenterRoutes(mux, s)
}

// registerHealthRoutes registers health check and diagnostics endpoints.
func registerHealthRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Health Check Endpoint
	// =============================================================================
	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if encErr := json.NewEncoder(w).Encode(map[string]string{"status": "ok"}); encErr != nil {
			logger.Error("Failed to encode health response", logger.Fields{"error": encErr})
		}
	})
	mux.HandleFunc("/api/diagnostics/ui-smoke-test", s.handleUISmokeTest)
}

// registerPageRoutes registers HTML page handlers and legacy redirects.
func registerPageRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Page Handlers (HTML Pages)
	// =============================================================================
	mux.HandleFunc("/", s.serveIndex)
	mux.HandleFunc("/settings", s.serveSettings)
	mux.HandleFunc("/profile", s.serveProfile)
	mux.HandleFunc("GET /my-notes", s.serveMyNotes)
	mux.HandleFunc("/vaults", s.serveVault)
	mux.HandleFunc("/vault", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/vaults", http.StatusMovedPermanently)
	})
	mux.HandleFunc("/skills", s.serveSkills)
	mux.HandleFunc("/templates", s.serveTemplates)
	mux.HandleFunc("/workflows", s.serveWorkflows)
	mux.HandleFunc("/mcp", s.serveMCP)
	mux.HandleFunc("/plugins", s.servePlugins)
	mux.HandleFunc("/models", s.serveModels)
	mux.HandleFunc("/agents", s.serveAgents)      // Clean URL
	mux.HandleFunc("/agents.html", s.serveAgents) // Legacy support
	mux.HandleFunc("/agents-detail.html", s.serveAgentsDetail)
	mux.HandleFunc("/agents/create", s.serveAgentsCreate)
	mux.HandleFunc("/agents-create.html", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/agents/create", http.StatusMovedPermanently)
	})
	mux.HandleFunc("/agents-edit.html", s.serveAgentsEdit)
	mux.HandleFunc("/agents-dashboard", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/agents", http.StatusFound)
	})
	// Workspace page routes use the globally unique folder slug. UUIDs remain
	// API-only and intentionally return 404 in this browser namespace.
	mux.HandleFunc("/workspaces/", s.handleWorkspacesRoutes) // /workspaces/{folder_slug}[/*]
	mux.HandleFunc("/notes/", s.handleNotesPageRoute)        // Focused note page: /notes/{id}
	mux.HandleFunc("/workspaces", s.serveWorkspaces)
	mux.HandleFunc("/action-center", s.serveActionCenter)
	mux.HandleFunc("/usage", s.serveUsage)
	mux.HandleFunc("/review", s.serveReview)
	mux.HandleFunc("/personalize", s.servePersonalize)
}

// registerStaticAssetRoutes registers static files, favicon, and agent/avatar file serving.
func registerStaticAssetRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Static File Server (CSS, JS, Icons, Assets)
	// =============================================================================
	mux.HandleFunc("/styles.css", s.serveStaticFile)
	mux.HandleFunc("/css/", s.serveStaticFile)
	mux.HandleFunc("/js/", s.serveStaticFile)
	mux.HandleFunc("/icons/", s.serveStaticFile)
	mux.HandleFunc("/fonts/", s.serveStaticFile)
	// Character art for the curated identity catalog. Served from the same
	// embedded tree as the rest of /static, so the catalog's repo-relative asset
	// paths resolve without a second asset pipeline.
	mux.HandleFunc("/characters/", s.serveStaticFile)
	mux.HandleFunc("/chat-area.html", s.serveStaticFile)
	mux.HandleFunc("/agents/", s.serveAgentFiles)

	// Favicon endpoint
	mux.HandleFunc("/favicon.svg", s.serveFavicon)
	mux.HandleFunc("/favicon.ico", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/favicon.svg", http.StatusMovedPermanently)
	})

	// =============================================================================
	// Agent Avatars (Static File Serving)
	// =============================================================================
	mux.HandleFunc("/avatars/", s.serveAvatarFiles)
}

// registerAgentRoutes registers agent CRUD/dashboard/evolution APIs and home-assistant routing.
func registerAgentRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Agent API Endpoints
	// =============================================================================
	agentHandler := agenthttp.New(s.Storage.AgentStore)
	agentHandler.ActivityLogger = s.Handlers.ActivityLogger
	agentHandler.SetCLIAgentRegistry(s.Handlers.CLIAgentRegistry)
	agentHandler.SetWorkspaceStore(s.Storage.WorkspaceStore)
	agentHandler.SetPersonalAssistantSupport(s.Storage.PersonalAssistant, s.Storage.UserProvider)
	agentHandler.SetDesktopOpener(s.resolvedDesktopOpener())
	if s.Storage.SessionStore != nil {
		agentHandler.SetSessionPurger(s.Storage.SessionStore)
	}
	// The "Manager of a deleted workspace" label follows the startup tidy's
	// rule, worked out on each list.
	if s.Handlers.Session != nil {
		agentHandler.SetDeletedWorkspaceManagerCheck(s.Handlers.Session.ManagerOfDeletedWorkspace)
	}
	// Deleting an agent drops its saved Agent Map tile; renaming one carries it
	// across (agents-page-ux FR-57, FR-58). Nil-checked because the map may not
	// have wired — the map's read path ignores orphans, so the worst case is a
	// stale row rather than a broken delete.
	if s.Storage.AgentMapPositions != nil {
		agentHandler.SetMapPositionStore(s.Storage.AgentMapPositions)
	}
	if s.Storage.AgentEditCarrier != nil {
		agentHandler.SetEditCarrier(s.Storage.AgentEditCarrier)
	}
	if s.Handlers.ExternalAgents != nil {
		agentHandler.SetClaudeSyncProvider(s.Handlers.ExternalAgents.ClaudeSyncData)
		agentHandler.SetCodexSyncProvider(s.Handlers.ExternalAgents.CodexSyncData)
	}
	if s.Handlers.ModelCategory != nil {
		agentHandler.SetModelCategoryStore(s.Handlers.ModelCategory.Store())
	}
	if s.Handlers.Skills != nil {
		agentHandler.SetSkillsManager(s.Handlers.Skills.Manager())
	}
	if s.Storage.SessionStore != nil {
		agentHandler.SetHireRecords(personalassistant.NewSQLiteHireRecords(s.Storage.SessionStore.DB()))
		// A hire the assistant offered in a conversation marks its proposal.
		agentHandler.SetHireProposals(personalassistant.NewSQLiteHireProposals(s.Storage.SessionStore.DB()))
	}
	// A hired agent runs on a model that is set up, so its first look can run.
	if s.Core != nil {
		var systemModel func() (string, string)
		if s.Core.ConfigManager != nil {
			systemModel = s.Core.ConfigManager.GetSystemModel
		}
		agentHandler.SetRunnableModelChooser(hireRunnableModel(s.Core.LLMFactory, systemModel))
		// The assistant's model is the System Model: a model edit on the Agents
		// page is mirrored into Settings, the reverse of the Settings page's own
		// push onto the assistant record.
		if s.Core.ConfigManager != nil {
			var providers agenthttp.ProviderAvailability
			if s.Core.LLMFactory != nil {
				providers = s.Core.LLMFactory
			}
			agentHandler.SetSystemModelWriter(s.Core.ConfigManager, providers)
		}
	}
	// A Researcher or Writer hire gets its role's blueprint through the
	// ordinary create pipeline, with the hired agent in the primary role.
	agentHandler.SetHireWorkspaces(hireWorkspaces{server: s})
	// A hire's first look is a goal run with its own origin, started by the
	// same scheduler as every goal run. Read at call time, so the scheduler's
	// wiring order does not matter.
	agentHandler.SetHireLookStarter(func(workspaceID string) (string, error) {
		if s.Workflow == nil || s.Workflow.TaskScheduler == nil {
			return "", errors.New("goal runs are not available on this server")
		}
		return s.Workflow.TaskScheduler.StartMissionRun(workspaceID, workspace.MissionOriginHireFirstLook)
	})
	appearanceUploadHandler := agenthttp.NewAppearanceUploadHandler(s.Storage.AgentStore, s.Storage.WorkspaceStore)
	mux.Handle("/api/agents", agentHandler)
	mux.HandleFunc("/api/agents/catalog", agenthttp.CatalogHandler)
	// Hire from the Agents page. Exact path, like /bulk, so it is never read as
	// an agent named "hire".
	mux.HandleFunc("/api/agents/hire", agentHandler.HandleHire)
	if s.Handlers.Evolution != nil {
		mux.HandleFunc("/api/evolution/assistant", s.Handlers.Evolution.GetAssistantProgress)
		mux.HandleFunc("/api/evolution/suggestions", s.Handlers.Evolution.GetSuggestions)
	}

	// Dashboard handlers
	dashboardHandler := agenthttp.NewDashboardHandler(s.Storage.AgentStore)
	dashboardHandler.ActivityLogger = s.Handlers.ActivityLogger
	dashboardHandler.SetCLIAgentRegistry(s.Handlers.CLIAgentRegistry)
	dashboardHandler.SetWorkspaceStore(s.Storage.WorkspaceStore)
	dashboardHandler.SetPersonalAssistantSupport(s.Storage.PersonalAssistant, s.Storage.UserProvider)
	// An agent with no model of its own is shown on Ori's default, which it
	// runs on, rather than as needing a model.
	if s.Core.ConfigManager != nil {
		dashboardHandler.SetDefaultModel(s.Core.ConfigManager.GetSystemModel)
	}
	// The roster the Agents page draws carries the same label as /api/agents.
	if s.Handlers.Session != nil {
		dashboardHandler.SetDeletedWorkspaceManagerCheck(s.Handlers.Session.ManagerOfDeletedWorkspace)
	}
	// The roster draws a progress ring per card, so the list carries the flat
	// XP-per-level threshold once rather than making the client ask per agent.
	if s.Handlers.Evolution != nil {
		dashboardHandler.SetXPPerLevelReporter(s.Handlers.Evolution)
	}
	if s.Handlers.ExternalAgents != nil {
		dashboardHandler.SetClaudeSyncProvider(s.Handlers.ExternalAgents.ClaudeSyncData)
		dashboardHandler.SetCodexSyncProvider(s.Handlers.ExternalAgents.CodexSyncData)
	}
	if steps, ok := s.Storage.AgentEditCarrier.(agenthttp.CopyStepReader); ok {
		dashboardHandler.SetCopyStepReader(steps)
	}
	if tracking, ok := s.Storage.AgentEditCarrier.(agenthttp.CopyTrackingReader); ok {
		dashboardHandler.SetCopyTrackingReader(tracking)
	}
	if s.Handlers.Skills != nil {
		if manager := s.Handlers.Skills.Manager(); manager != nil {
			dashboardHandler.SetSkillInventory(func(agentName string) (map[string]bool, error) {
				collection, err := manager.ListSkills(agentName)
				if err != nil {
					return nil, err
				}
				enabled := make(map[string]bool, len(collection))
				for _, skill := range collection {
					enabled[skill.Name] = enabled[skill.Name] || skill.Enabled
				}
				return enabled, nil
			})
		}
	}
	mux.HandleFunc("/api/agents/dashboard/list", dashboardHandler.ListAgentsWithStats)
	mux.HandleFunc("/api/agents/dashboard/stats", dashboardHandler.GetDashboardStats)

	// Bounded bulk-operation endpoint (delete / add_tags / remove_tags /
	// set_favorite). Registered as an exact path so it resolves before the
	// generic /api/agents/ subpath handler and is never read as an agent named
	// "bulk" (PRD FR46).
	mux.HandleFunc("/api/agents/bulk", agentHandler.HandleBulk)

	// "Add to my agents": copy an agent that only a trusted workspace holds into
	// the user's agents. Exact path, like /bulk, so it is never read as an agent
	// named "add-from-workspace".
	mux.HandleFunc("/api/agents/add-from-workspace", agentHandler.HandleAddFromWorkspace)

	mux.HandleFunc("/api/agents/", func(w http.ResponseWriter, r *http.Request) {
		// Route evolution API requests first
		if s.Handlers.Evolution != nil && strings.HasSuffix(r.URL.Path, "/evolution/path") && r.Method == http.MethodPost {
			s.Handlers.Evolution.SetAgentPath(w, r)
			return
		}
		if s.Handlers.Evolution != nil && strings.HasSuffix(r.URL.Path, "/evolution") && r.Method == http.MethodGet {
			s.Handlers.Evolution.GetAgentEvolution(w, r)
			return
		}
		if s.Handlers.Evolution != nil && strings.HasSuffix(r.URL.Path, "/feed") && r.Method == http.MethodPost {
			s.Handlers.Evolution.FeedAgent(w, r)
			return
		}
		// Read-only settings ownership inspection. Exact suffix, before the
		// substring /detail match below.
		if agenthttp.IsSettingsOwnershipPath(r.URL.Path) {
			dashboardHandler.GetSettingsOwnership(w, r)
			return
		}
		// Route dashboard detail requests first
		if strings.Contains(r.URL.Path, "/detail") {
			dashboardHandler.GetAgentDetail(w, r)
			return
		}
		// Route status update requests
		if strings.Contains(r.URL.Path, "/status") && r.Method == http.MethodPost {
			dashboardHandler.UpdateAgentStatus(w, r)
			return
		}
		// Route activity log requests
		if strings.Contains(r.URL.Path, "/activity") && r.Method == http.MethodGet {
			dashboardHandler.GetAgentActivity(w, r)
			return
		}
		// Route appearance upload/delete requests.
		//
		// An exact suffix, not a substring: the old `strings.Contains(path,
		// "/avatar")` matched any agent whose name merely contained the word,
		// and it is also how `/avatar` would keep working by accident. The old
		// route is gone and must return the normal not-found result rather than
		// proxying (FR-60/FR-62).
		if agenthttp.IsAppearanceUploadPath(r.URL.Path) {
			appearanceUploadHandler.ServeHTTP(w, r)
			return
		}
		// Show in Finder: open one of the user's agent folders in the
		// Workspace Directory. The folder is resolved from the store by name.
		if agenthttp.IsAgentRevealPath(r.URL.Path) {
			agentHandler.HandleReveal(w, r)
			return
		}
		// Agent-centric workspace assignment: PUT /api/agents/{name}/workspaces
		if strings.HasSuffix(r.URL.Path, "/workspaces") && r.Method == http.MethodPut {
			agentHandler.AssignWorkspaces(w, r)
			return
		}
		// Global Default Toolbox — the agent's explicit skill selection for
		// direct, non-workspace chat (PRD FR-24).
		if strings.HasSuffix(r.URL.Path, "/default-toolbox") {
			agentHandler.HandleDefaultToolbox(w, r)
			return
		}
		// Regular agent requests - delegate to agentHandler
		agentHandler.ServeHTTP(w, r)
	})

	// Agent capabilities endpoint
	mux.HandleFunc("/api/agents/capabilities", s.Handlers.Orchestration.AgentCapabilitiesHandler)

	// Agent auto-config endpoints
	mux.HandleFunc("/api/agents/auto-config", s.Handlers.AutoConfig.Handle)
	mux.HandleFunc("/api/agents/auto-config/availability", s.Handlers.AutoConfig.CheckLLMAvailabilityHandler)

	// Home assistant task routing endpoint
	homeAssistantRouteHandler := agenthttp.NewHomeAssistantRouteHandler(s.Storage.AgentStore)
	homeAssistantRouteHandler.SetSystemModelReader(s.Core.ConfigManager)
	homeAssistantWorkspaceResolver := agenthttp.NewHomeAssistantWorkspaceResolver(
		s.Storage.WorkspaceStore,
		s.Storage.AgentStore,
	)
	if s.Storage.SessionStore != nil {
		traceStore := agenthttp.NewSQLiteHomeAssistantIntakeTraceStore(s.Storage.SessionStore.DB())
		homeAssistantRouteHandler.SetIntakeTraceStore(traceStore)
		homeAssistantWorkspaceResolver.SetFeedbackReader(traceStore)
	}
	if s.Storage.PersonalHQ != nil {
		homeAssistantWorkspaceResolver.SetHQProvider(&homeAssistantHQAdapter{
			service:  s.Storage.PersonalHQ,
			provider: s.Storage.UserProvider,
		})
	}
	homeAssistantRouteHandler.SetWorkspaceResolver(homeAssistantWorkspaceResolver)
	homeAssistantRouteHandler.SetCalendarOpsPreference(s.Handlers.CalendarOps)
	if s.Storage.PersonalAssistant != nil {
		homeAssistantRouteHandler.SetPersonalAssistantContextProvider(personalAssistantContextAdapter{
			relationship: s.Storage.PersonalAssistant,
			profiles:     s.Storage.UserStore,
			workspaces:   s.Storage.WorkspaceStore,
			knowledge:    s.Storage.PersonalAssistantKnowledge,
		}, "local")
	}
	if s.Storage != nil && s.Integration != nil {
		homeAssistantRouteHandler.SetRuntimeResolver(
			workspace.NewAgentRuntimeResolver(
				s.Storage.AgentStore,
				s.Storage.WorkspaceStore,
				s.Integration.MCPRegistry,
				s.Integration.MCPConfigManager,
			),
		)
	}
	mux.HandleFunc("/api/home-assistant/route", homeAssistantRouteHandler.RouteHandler)
	mux.HandleFunc("/api/home-assistant/trace", homeAssistantRouteHandler.TraceHandler)
	mux.HandleFunc("/api/home-assistant/trace/summary", homeAssistantRouteHandler.TraceSummaryHandler)

	// Home harness inline endpoint: answers app-introspection / app-navigation
	// prompts using the cross-workspace home snapshot and read-only home tools,
	// and holds the hired assistant's everyday conversations. The two reads
	// list and open those conversations; both validate the relationship first.
	homeAssistantAskHandler := s.newHomeAssistantAskHandler()
	if s.Handlers.Chat != nil {
		homeAssistantAskHandler.HQConnections = s.Handlers.Chat
		homeAssistantRouteHandler.HasHQConnections = s.Handlers.Chat.HasHQConnections
	}
	agentHandler.SetHireConversationAllowed(homeAssistantAskHandler.HireConversationAllowed)
	if s.Handlers.Session != nil {
		s.Handlers.Session.SetHireConversationAllowed(homeAssistantAskHandler.HireConversationAllowed)
		if s.Storage.SessionStore != nil {
			homeAssistantAskHandler.Projects.DB = s.Storage.SessionStore.DB()
			homeAssistantAskHandler.ProjectSetup = s.Handlers.Session
			mux.HandleFunc("POST /api/personal-assistant/projects/{id}/setup", homeAssistantAskHandler.SetupProject)
			mux.HandleFunc("POST /api/personal-assistant/projects/{id}/change", homeAssistantAskHandler.EditProject)
		}
	}
	homeAssistantRouteHandler.FolderConversation = homeAssistantAskHandler.FolderConversationRoute
	homeAssistantRouteHandler.LinkConversation = homeAssistantAskHandler.LinkConversationRoute
	homeAssistantRouteHandler.PanelContext = homeAssistantAskHandler.ResolvePanelRouteContext
	homeAssistantRouteHandler.ConversationRoute = homeAssistantAskHandler.ValidateRouteConversation
	homeAssistantRouteHandler.OperationRequest = homeAssistantAskHandler.OperationRequestSupported
	homeAssistantRouteHandler.ReviewedIntegrationSetup = homeAssistantAskHandler.ReviewedIntegrationSetupOpen
	homeAssistantRouteHandler.FolderPathNamed = homeAssistantAskHandler.FolderPathNamed
	if s.Handlers.Contacts != nil {
		homeAssistantAskHandler.Contacts = s.Handlers.Contacts.Service()
		s.Handlers.Contacts.SetMessageCards(homeAssistantAskHandler)
		homeAssistantRouteHandler.MessageRequest = homeAssistantAskHandler.MessageRequestOwned
	}
	mux.HandleFunc("/api/home-assistant/ask", homeAssistantAskHandler.AskHandler)
	mux.Handle("POST /api/chat/delegation", &chatDelegation{server: s, assistant: homeAssistantAskHandler})
	mux.HandleFunc("POST /api/home-assistant/today/action", homeAssistantAskHandler.TodayActionHandler)
	mux.HandleFunc("/api/home-assistant/model", homeAssistantAskHandler.ModelHandler)
	// Assistant operations ("Operate Ori"): the asking tab reads an operation
	// and reports what it observed. None of these can create or start work.
	mux.HandleFunc("GET /api/home-assistant/operations/capability", homeAssistantAskHandler.OperationCapabilityHandler)
	mux.HandleFunc("GET /api/home-assistant/operations/{id}", homeAssistantAskHandler.OperationHandler)
	mux.HandleFunc("POST /api/home-assistant/operations/{id}/ack", homeAssistantAskHandler.OperationAckHandler)
	mux.HandleFunc("POST /api/home-assistant/operations/{id}/watch", homeAssistantAskHandler.OperationWatchHandler)
	mux.HandleFunc("POST /api/home-assistant/operations/{id}/cancel", homeAssistantAskHandler.OperationCancelHandler)
	mux.HandleFunc("POST /api/home-assistant/operations/{id}/start", homeAssistantAskHandler.OperationStartHandler)
	// Review/cancel are data-only. Only Ask consumes a canonical exact approval,
	// through the dedicated budgeted research broker; there is no URL proxy.
	mux.HandleFunc("POST /api/home-assistant/research/review", homeAssistantAskHandler.ResearchReviewHandler)
	mux.HandleFunc("POST /api/home-assistant/research/cancel", homeAssistantAskHandler.CancelResearchReviewHandler)
	mux.HandleFunc("POST /api/home-assistant/context", homeAssistantAskHandler.WorkspaceContextHandler)
	mux.HandleFunc("GET /api/home-assistant/conversations", homeAssistantAskHandler.ConversationsHandler)
	mux.HandleFunc("GET /api/home-assistant/conversations/{id}", homeAssistantAskHandler.ConversationHandler)
	mux.HandleFunc("GET /api/home-assistant/conversations/{id}/arrangements/{arrangement_id}", homeAssistantAskHandler.ArrangementHistoryHandler)
	mux.HandleFunc("POST /api/home-assistant/conversations/{id}/arrangements/{arrangement_id}/group-review", homeAssistantAskHandler.ArrangementGroupReviewHandler)
	mux.HandleFunc("POST /api/home-assistant/conversations/{id}/arrangements/{arrangement_id}/decline", homeAssistantAskHandler.ArrangementDeclineHandler)
	// The assistant's offer to hire: Not now and Adjust record the offer's
	// state; Hire and start is POST /api/agents/hire with the offer's id.
	mux.HandleFunc("POST /api/personal-assistant/hire-proposals/{proposalID}/decline", homeAssistantAskHandler.DeclineHireProposalHandler)
	mux.HandleFunc("POST /api/personal-assistant/hire-proposals/{proposalID}/workspace", homeAssistantAskHandler.WorkspaceHireProposalHandler)
	mux.HandleFunc("POST /api/personal-assistant/hire-proposals/{proposalID}/adjust", homeAssistantAskHandler.AdjustHireProposalHandler)
	mux.HandleFunc("GET /api/home-assistant/folder-context/choices", homeAssistantAskHandler.FolderChoicesHandler)
	mux.HandleFunc("POST /api/home-assistant/folder-context/attachment", homeAssistantAskHandler.FolderAttachmentHandler)
	mux.HandleFunc("POST /api/home-assistant/folder-context/select", homeAssistantAskHandler.SelectFolderContextHandler)
	mux.HandleFunc("POST /api/home-assistant/folder-context/recommendation", homeAssistantAskHandler.RefreshFolderRecommendationHandler)
	mux.HandleFunc("POST /api/home-assistant/folder-context/detach", homeAssistantAskHandler.DetachFolderContextHandler)
	mux.HandleFunc("POST /api/home-assistant/folder-context/review", homeAssistantAskHandler.ReviewFolderSetupHandler)
	mux.HandleFunc("POST /api/home-assistant/folder-context/review/close", homeAssistantAskHandler.CloseFolderReviewHandler)
	// The composer's Add link: observe one address and hold it for the turn.
	mux.HandleFunc("GET /api/home-assistant/link-context/availability", homeAssistantAskHandler.LinkAvailabilityHandler)
	mux.HandleFunc("POST /api/home-assistant/link-context/select", homeAssistantAskHandler.SelectLinkContextHandler)
	mux.HandleFunc("POST /api/home-assistant/link-context/detach", homeAssistantAskHandler.DetachLinkContextHandler)
	// Saving a conversation draft to the HQ backlog: review (no write), then save.
	mux.HandleFunc("POST /api/home-assistant/drafts/review", homeAssistantAskHandler.DraftReviewHandler)
	mux.HandleFunc("POST /api/home-assistant/drafts/save", homeAssistantAskHandler.DraftSaveHandler)
	// Resuming and updating a saved draft, by its canonical Ticket ID.
	mux.HandleFunc("GET /api/home-assistant/drafts/{ticketID}", homeAssistantAskHandler.SavedDraftHandler)
	mux.HandleFunc("POST /api/home-assistant/drafts/{ticketID}/review", homeAssistantAskHandler.DraftUpdateReviewHandler)
	mux.HandleFunc("POST /api/home-assistant/drafts/{ticketID}/update", homeAssistantAskHandler.DraftUpdateHandler)
}

// registerSettingsRoutes registers settings, API keys, vault mount, Web3 (capability-gated), and reset.
func registerSettingsRoutes(mux *http.ServeMux, s *Server) {
	caps := s.privateCapabilitiesSnapshot()

	// =============================================================================
	// Settings and Configuration Endpoints
	// =============================================================================
	mux.HandleFunc("/api/settings", s.Handlers.Settings.SettingsHandler)
	mux.HandleFunc("/api/settings/session", s.Handlers.Settings.SessionSettingsHandler)
	mux.HandleFunc("/api/settings/economy", s.Handlers.Settings.EconomySettingsHandler)
	mux.HandleFunc("/api/settings/workspace-root", s.Handlers.Settings.WorkspaceRootSettingsHandler)
	mux.HandleFunc("/api/settings/vault-root", s.Handlers.Settings.VaultRootSettingsHandler)
	mux.HandleFunc("/api/settings/vault-idle", s.Handlers.Settings.VaultIdleSettingsHandler)
	mux.HandleFunc("/api/settings/templates-root", s.Handlers.Settings.TemplatesRootSettingsHandler)
	mux.HandleFunc("/api/api-key", s.Handlers.Settings.APIKeyHandler)
	mux.HandleFunc("/api/providers", s.Handlers.Settings.ProvidersHandler)
	mux.HandleFunc("/api/settings/plan-tools", s.Handlers.Settings.PlanToolsHandler)
	s.Handlers.Settings.ReviewMemoryDecision = s.reviewMemoryDecision
	mux.HandleFunc("/api/settings/system-model", s.Handlers.Settings.SystemModelHandler)
	mux.HandleFunc("/api/settings/available-models", s.Handlers.Settings.AvailableModelsHandler)
	mux.HandleFunc("/api/settings/system-paths", s.Handlers.Settings.SystemPathsHandler)
	mux.HandleFunc("/api/settings/external-agents", s.Handlers.Settings.ExternalAgentsSettingsHandler)
	mux.HandleFunc("/api/settings/speech", s.Handlers.Settings.SpeechSettingsHandler)
	mux.HandleFunc("/api/settings/utility", s.Handlers.Settings.UtilitySettingsHandler)
	mux.HandleFunc("/api/settings/mac-wake", s.Handlers.Settings.MacWakeSettingsHandler)
	mux.HandleFunc("/api/settings/mac-wake/permission", s.Handlers.Settings.MacWakePermissionHandler)
	mux.HandleFunc("/api/transcribe", s.Handlers.Speech.Transcribe)
	if s.Handlers.Connections != nil {
		s.Handlers.Connections.Register(mux)
	}
	if s.Handlers.EmailSetup != nil {
		s.Handlers.EmailSetup.Register(mux)
	}
	if s.Handlers.GitHub != nil {
		s.Handlers.GitHub.Register(mux)
		s.Handlers.GitHub.RegisterProposalRoutes(mux)
	}
	mux.HandleFunc("GET /api/observe/changes", s.Handlers.Observe.Changes)
	if o := s.Handlers.Observe; o != nil {
		mux.HandleFunc("GET "+observe.ChromePath, o.Chrome)
		mux.HandleFunc("POST /api/observe", func(w http.ResponseWriter, r *http.Request) {
			if !workspace.ExactLocalOrigin(r) {
				http.Error(w, "Local requests only", http.StatusForbidden)
				return
			}
			o.Control(w, r)
		})
	}
	if s.Handlers.Vault != nil {
		mux.Handle("/api/vault", s.Handlers.Vault)
		mux.Handle("/api/vault/", s.Handlers.Vault)
	}

	// Web3 Wallet endpoints
	if caps.Web3Wallet {
		mux.HandleFunc("/api/web3-wallet", s.Handlers.Settings.Web3WalletHandler)
		mux.HandleFunc("/api/web3-chains", s.Handlers.Settings.Web3ChainsHandler)
	}

	registerResetRoutes(mux, s)
}

// registerResetRoutes is the narrow control surface allowed through a pending
// reset fence. Do not add ordinary application handlers or method-based GET
// exemptions here: several existing GET handlers can write or start work.
func registerResetRoutes(mux *http.ServeMux, s *Server) {
	settingsreset.RegisterResetStatusRoutes(mux, s.resetLease)
	mux.HandleFunc("/api/reset", s.Handlers.Reset.HandleReset)
	mux.HandleFunc("/api/reset/preview", s.Handlers.Reset.GetResetPreview)
	mux.HandleFunc("/api/reset/operations/{id}", func(w http.ResponseWriter, r *http.Request) {
		// Readiness belongs to the same response as the receipt. A separate
		// health probe could reach a different listener after a process exits.
		if r.Method == http.MethodGet && s.resetLease != nil {
			if release, err := s.resetWork.Enter(); err == nil {
				defer release()
				w.Header().Set(settingsreset.ResetReadyHeader, "1")
				w.Header().Set("X-Ori-Reset-Entry", s.resetEntry(r))
			}
		}
		s.Handlers.Reset.GetOperation(w, r)
	})
}

// registerChatRoutes registers the chat endpoint.
func registerChatRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Chat Endpoint
	// =============================================================================
	mux.HandleFunc("/api/chat", s.Handlers.Chat.ChatHandler)
	mux.HandleFunc("/api/chat/write-card", s.Handlers.Chat.WriteCardHandler)
	mux.HandleFunc("/api/chat/model", s.Handlers.Chat.ModelHandler)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/lead-conversation/open", s.Handlers.Chat.LeadConversationOpen)
}

// registerUpdateRoutes registers update-check endpoints.
func registerUpdateRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Update Management Endpoints
	// =============================================================================
	updateHandler := updatehttp.NewHandler(s.Integration.UpdateManager)
	mux.HandleFunc("/api/updates/check", updateHandler.CheckUpdatesHandler)
	mux.HandleFunc("/api/updates/releases", updateHandler.ListReleasesHandler)
	mux.HandleFunc("/api/updates/version", updateHandler.GetVersionHandler)
}

// registerFileParsingRoutes registers file parse/upload/content endpoints.
func registerFileParsingRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// File Parsing Endpoint
	// =============================================================================
	fileHandler := filehttp.NewHandler()
	mux.HandleFunc("/api/files/parse", fileHandler.ParseFileHandler)
	mux.HandleFunc("/api/files/upload", fileHandler.UploadFileHandler)
	mux.HandleFunc("/api/files/content", fileHandler.GetFileHandler)
}

// registerOnboardingRoutes registers onboarding, smart onboarding, user profile, theme, and notes-behavior preferences.
func registerOnboardingRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Onboarding Endpoints
	// =============================================================================
	mux.HandleFunc("/api/onboarding/status", s.Handlers.Onboarding.GetStatus)
	mux.HandleFunc("/api/onboarding/names", s.Handlers.Onboarding.SaveNames)
	mux.HandleFunc("/api/onboarding/timezone", s.Handlers.Onboarding.SaveTimezone)
	mux.HandleFunc("/api/onboarding/step", s.Handlers.Onboarding.CompleteStep)
	mux.HandleFunc("/api/onboarding/skip-step", s.Handlers.Onboarding.SkipStep)
	mux.HandleFunc("/api/onboarding/skip", s.Handlers.Onboarding.Skip)
	mux.HandleFunc("/api/onboarding/complete", s.Handlers.Onboarding.Complete)
	mux.HandleFunc("/api/onboarding/reset", s.Handlers.Onboarding.Reset)

	if s.Handlers.LearningMissions != nil {
		s.Handlers.LearningMissions.Register(mux)
	}

	// Save to Ori: links the owner kept, in Ori's own records
	if s.Handlers.SavedLinks != nil {
		s.Handlers.SavedLinks.Register(mux)
	}

	// Onboarding progression (quest log)
	if s.Handlers.Progression != nil {
		mux.HandleFunc("/api/progression", s.Handlers.Progression.GetStatus)
		mux.HandleFunc("/api/progression/dismiss", s.Handlers.Progression.Dismiss)
		mux.HandleFunc("/api/progression/skip", s.Handlers.Progression.Skip)
		mux.HandleFunc("/api/progression/reset", s.Handlers.Progression.Reset)
	}

	// City Economy (Craft, Harvest, Farms, Energy). Registered unconditionally:
	// the handler itself answers 404 on every route when the feature flag is off,
	// so the flag can be read per request rather than baked in at boot.
	if s.Handlers.Economy != nil {
		mux.HandleFunc("/api/economy", s.Handlers.Economy.GetOverview)
		mux.HandleFunc("/api/economy/harvest", s.Handlers.Economy.Harvest)
		mux.HandleFunc("/api/economy/quote", s.Handlers.Economy.Quote)
	}

	// Smart onboarding endpoints (AI-powered profile inference)
	localReview := http.NewCrossOriginProtection()
	mux.Handle("/api/onboarding/detect", localReview.Handler(http.HandlerFunc(s.Handlers.SmartOnboarding.Detect)))
	mux.HandleFunc("/api/onboarding/specialists", s.Handlers.SmartOnboarding.Specialists)
	mux.HandleFunc("/api/onboarding/profile", s.Handlers.SmartOnboarding.InferProfile)
	mux.HandleFunc("/api/onboarding/describe", s.Handlers.SmartOnboarding.Describe)
	mux.HandleFunc("/api/onboarding/config", s.Handlers.SmartOnboarding.GenerateConfig)
	mux.HandleFunc("/api/onboarding/apply-config", s.Handlers.SmartOnboarding.Apply)
	mux.HandleFunc("/api/onboarding/update-profile", s.Handlers.SmartOnboarding.UpdateProfile)
	mux.HandleFunc("/api/onboarding/user-profile", s.Handlers.SmartOnboarding.GetStoredProfile)
	mux.Handle("/api/onboarding/preferred-tools", localReview.Handler(http.HandlerFunc(s.Handlers.SmartOnboarding.AddPreferredTools)))
	mux.HandleFunc("/api/onboarding/personalize", s.Handlers.SmartOnboarding.SavePersonalization)

	if s.Handlers.User != nil {
		mux.HandleFunc("/api/user/profile", s.Handlers.User.Profile)
	}

	registerPersonalAssistantRoutes(mux, s)
	registerSetupJourneyRoutes(mux, s)
	registerSampleLibraryRoutes(mux, s)
	registerPersonalHQRoutes(mux, s)
	registerDailyBriefRoutes(mux, s)

	// Theme endpoints
	mux.HandleFunc("/api/theme", func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			s.Handlers.Onboarding.GetTheme(w, r)
		case http.MethodPost:
			s.Handlers.Onboarding.SetTheme(w, r)
		default:
			orihttp.MethodNotAllowed(w)
		}
	})

	// Notes open-behavior preference: "modal" (default), "page", "page-new-tab".
	mux.HandleFunc("/api/notes-open-behavior", func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			s.Handlers.Onboarding.GetNotesOpenBehavior(w, r)
		case http.MethodPost:
			s.Handlers.Onboarding.SetNotesOpenBehavior(w, r)
		default:
			orihttp.MethodNotAllowed(w)
		}
	})
}

// registerDeviceRoutes registers device info/capability endpoints.
func registerDeviceRoutes(mux *http.ServeMux, s *Server) {
	mux.HandleFunc("/api/device/info", s.Handlers.Device.GetDeviceInfo)
	mux.HandleFunc("/api/device/type", s.Handlers.Device.SetDeviceType)
	mux.HandleFunc("/api/device/wifi/current", s.Handlers.Device.GetCurrentWiFi)
	mux.HandleFunc("/api/device/ollama", s.Handlers.Device.GetOllamaStatus)
	mux.HandleFunc("/api/device/local-ai", s.Handlers.Device.GetLocalAI)
	mux.HandleFunc("/api/device/local-ai/opened", s.Handlers.Device.OpenLocalAI)
	mux.HandleFunc("/api/device/local-ai/programs", s.Handlers.Device.LookForLocalPrograms)
	mux.HandleFunc("/api/device/local-ai/open-ollama", s.Handlers.Device.OpenOllama)
	mux.HandleFunc("/api/device/local-ai/download", s.Handlers.Device.ModelDownload)
	mux.HandleFunc("/api/device/capabilities", s.Handlers.Device.GetCapabilities)
	mux.HandleFunc("/api/device/detect-hardware", s.Handlers.Device.DetectHardware)
}

// registerUsageRoutes registers usage and cost tracking endpoints.
func registerUsageRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Usage and Cost Tracking Endpoints
	// =============================================================================
	mux.HandleFunc("/api/usage/stats/all", s.Handlers.Usage.GetAllTimeStats)
	mux.HandleFunc("/api/usage/stats/today", s.Handlers.Usage.GetTodayStats)
	mux.HandleFunc("/api/usage/stats/month", s.Handlers.Usage.GetThisMonthStats)
	mux.HandleFunc("/api/usage/stats/range", s.Handlers.Usage.GetCustomRangeStats)
	mux.HandleFunc("/api/usage/summary", s.Handlers.Usage.GetSummary)
	mux.HandleFunc("/api/usage/utility", s.Handlers.Usage.GetUtilityMetrics)
	mux.HandleFunc("/api/usage/pricing", s.Handlers.Usage.GetPricingModels)
	mux.HandleFunc("/api/usage/limits", s.Handlers.Usage.GetLimits)
	mux.HandleFunc("/api/usage/limits/claude-mirror", s.Handlers.Usage.ClaudeMirror)
}

// registerModelCategoryRoutes registers model category and auto-categorize endpoints.
func registerModelCategoryRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Model Category Endpoints
	// =============================================================================
	if s.Handlers.ModelCategory != nil {
		mux.HandleFunc("/api/model-categories", s.Handlers.ModelCategory.CategoriesHandler)
		mux.HandleFunc("/api/model-categories/reorder", s.Handlers.ModelCategory.ReorderCategoriesHandler)
		mux.HandleFunc("/api/model-categories/view-preference", s.Handlers.ModelCategory.SetViewPreferenceHandler)
		mux.HandleFunc("/api/model-categories/", s.Handlers.ModelCategory.CategoryHandler)
		mux.HandleFunc("/api/models/", func(w http.ResponseWriter, r *http.Request) {
			// Handle model category assignments
			if strings.HasSuffix(r.URL.Path, "/categories") {
				s.Handlers.ModelCategory.SetModelAssignmentsHandler(w, r)
				return
			}
			// Otherwise, 404
			orihttp.NotFound(w, "Not found")
		})
	}

	// Auto-categorize endpoints (requires both category store and LLM)
	if s.Handlers.AutoCategorize != nil {
		mux.HandleFunc("/api/models/auto-categorize/availability", s.Handlers.AutoCategorize.CheckAvailabilityHandler)
		mux.HandleFunc("/api/models/auto-categorize", s.Handlers.AutoCategorize.Suggest)
	}
}

// registerLocationRoutes registers location zone management endpoints.
func registerLocationRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Location Management Endpoints
	// =============================================================================
	mux.HandleFunc("/api/location/current", s.Handlers.Location.GetCurrentLocation)
	mux.HandleFunc("/api/location/zones", func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			s.Handlers.Location.GetZones(w, r)
		case http.MethodPost:
			s.Handlers.Location.CreateZone(w, r)
		default:
			orihttp.MethodNotAllowed(w)
		}
	})
	mux.HandleFunc("/api/location/zones/", func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodPut:
			s.Handlers.Location.UpdateZone(w, r)
		case http.MethodDelete:
			s.Handlers.Location.DeleteZone(w, r)
		default:
			orihttp.MethodNotAllowed(w)
		}
	})
	mux.HandleFunc("/api/location/override", s.Handlers.Location.SetManualLocation)
}

// registerMCPRoutes registers MCP server management and registry endpoints.
func registerMCPRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// MCP (Model Context Protocol) Endpoints
	// =============================================================================
	mux.HandleFunc("GET /api/mcp/servers", s.Handlers.MCP.ListServersHandler)
	mux.HandleFunc("POST /api/mcp/servers", s.Handlers.MCP.AddServerHandler)
	mux.HandleFunc("DELETE /api/mcp/servers/{name}", s.Handlers.MCP.RemoveServerHandler)
	mux.HandleFunc("POST /api/mcp/servers/{name}/enable", s.Handlers.MCP.EnableServerHandler)
	mux.HandleFunc("POST /api/mcp/servers/{name}/disable", s.Handlers.MCP.DisableServerHandler)
	mux.HandleFunc("GET /api/mcp/servers/{name}/tools", s.Handlers.MCP.GetServerToolsHandler)
	mux.HandleFunc("GET /api/mcp/servers/{name}/details", s.Handlers.MCP.GetServerDetailsHandler)
	mux.HandleFunc("GET /api/mcp/servers/{name}/status", s.Handlers.MCP.GetServerStatusHandler)
	mux.HandleFunc("POST /api/mcp/servers/{name}/test", s.Handlers.MCP.TestConnectionHandler)
	mux.HandleFunc("POST /api/mcp/servers/{name}/retry", s.Handlers.MCP.RetryConnectionHandler)
	mux.HandleFunc("POST /api/mcp/servers/{name}/connect", s.Handlers.MCP.ConnectServerHandler)
	mux.HandleFunc("POST /api/mcp/servers/{name}/disconnect", s.Handlers.MCP.DisconnectServerHandler)
	mux.HandleFunc("GET /api/mcp/servers/{name}/oauth-status", s.Handlers.MCP.GetServerOAuthStatusHandler)
	mux.HandleFunc("GET /api/mcp/oauth/callback", s.Handlers.MCP.OAuthCallbackHandler)

	// =============================================================================
	// Calendar Ops guided connector setup
	// =============================================================================
	mux.HandleFunc("GET /api/calendar-ops/setup", s.Handlers.CalendarOps.Setup)
	mux.HandleFunc("POST /api/calendar-ops/setup/connector", s.Handlers.CalendarOps.Connector)
	mux.HandleFunc("POST /api/calendar-ops/setup/suggest-mappings", s.Handlers.CalendarOps.SuggestMappings)
	mux.HandleFunc("POST /api/calendar-ops/setup/validate", s.Handlers.CalendarOps.Validate)
	mux.HandleFunc("POST /api/calendar-ops/setup/save", s.Handlers.CalendarOps.Save)
	// Calendars on this Mac: Allow access is a person's click on this page,
	// never an agent's tool; the second opens System Settings after a refusal.
	mux.HandleFunc("POST /api/calendar-ops/setup/mac-access", s.Handlers.CalendarOps.MacAccess)
	mux.HandleFunc("POST /api/calendar-ops/setup/mac-privacy-settings", s.Handlers.CalendarOps.MacPrivacySettings)

	// Calendar Ops safe gateway: normalized reads (cached, bounded) and the
	// two-step mutation preview/confirm boundary. Every route resolves
	// ownership/readiness itself (CalendarMCPGateway, FR24/FR25); the browser
	// never talks to an MCP server directly.
	mux.HandleFunc("GET /api/calendar-ops/capabilities", s.Handlers.CalendarOps.Capabilities)
	mux.HandleFunc("GET /api/calendar-ops/calendars", s.Handlers.CalendarOps.Calendars)
	mux.HandleFunc("GET /api/calendar-ops/events", s.Handlers.CalendarOps.Events)
	mux.HandleFunc("GET /api/calendar-ops/events/detail", s.Handlers.CalendarOps.EventDetail)
	mux.HandleFunc("GET /api/calendar-ops/free-windows", s.Handlers.CalendarOps.FreeWindows)
	mux.HandleFunc("POST /api/calendar-ops/events/prepare", s.Handlers.CalendarOps.Prepare)
	mux.HandleFunc("GET /api/calendar-ops/events/prep-status", s.Handlers.CalendarOps.PrepStatus)
	mux.HandleFunc("POST /api/calendar-ops/mutations/preview", s.Handlers.CalendarOps.Preview)
	mux.HandleFunc("POST /api/calendar-ops/mutations/confirm", s.Handlers.CalendarOps.Confirm)

	// Home/Personal HQ Calendar Ops portal (FR49-51): a single bounded read,
	// resolved for the current user rather than a caller-supplied workspace id.
	mux.HandleFunc("GET /api/calendar-ops/home-portal-summary", s.Handlers.CalendarOps.PortalSummary)

	// The HQ Calendar station's own connection to the calendars on this Mac:
	// no workspace, no agent (FR20, FR23-FR30). Asking macOS for access is
	// setup/mac-access above, on the person's click.
	mux.HandleFunc("GET /api/calendar-ops/mac-calendars", s.Handlers.CalendarOps.MacCalendars)
	mux.HandleFunc("GET /api/calendar-ops/mac-connection", s.Handlers.CalendarOps.GetMacConnection)
	mux.HandleFunc("PUT /api/calendar-ops/mac-connection", s.Handlers.CalendarOps.SaveMacConnection)
	mux.HandleFunc("DELETE /api/calendar-ops/mac-connection", s.Handlers.CalendarOps.DeleteMacConnection)

	// The HQ Contacts station: Beeper Desktop on this Mac, read only.
	mux.HandleFunc("GET /api/contacts/status", s.Handlers.Contacts.Status)
	mux.HandleFunc("POST /api/contacts/open-beeper", s.Handlers.Contacts.OpenBeeper)
	// Connecting: the page opens Beeper's own page on the person's press, and
	// Beeper sends the browser back to the callback (oauthCallbackPaths).
	mux.HandleFunc("POST /api/contacts/connect", s.Handlers.Contacts.Connect)
	mux.HandleFunc("DELETE /api/contacts/connect", s.Handlers.Contacts.CancelConnect)
	mux.HandleFunc("GET "+beeperhttp.CallbackPath, s.Handlers.Contacts.Callback)
	mux.HandleFunc("PUT /api/contacts/accounts", s.Handlers.Contacts.Choose)
	mux.HandleFunc("POST /api/contacts/unlock", s.Handlers.Contacts.Unlock)
	mux.HandleFunc("DELETE /api/contacts/connection", s.Handlers.Contacts.Disconnect)
	mux.HandleFunc("GET /api/contacts/people", s.Handlers.Contacts.People)
	mux.HandleFunc("POST /api/contacts/people/read", s.Handlers.Contacts.ReadPeople)
	mux.HandleFunc("POST /api/contacts/people/suggest", s.Handlers.Contacts.SuggestClose)
	mux.HandleFunc("PUT /api/contacts/people/{key}", s.Handlers.Contacts.KeepClose)
	mux.HandleFunc("POST /api/contacts/people/{key}/say-hi", s.Handlers.Contacts.SayHi)
	// The Contacts section of today's brief. The brief's own routes name nobody.
	mux.HandleFunc("GET /api/contacts/brief", s.Handlers.Contacts.Brief)
	mux.HandleFunc("POST /api/contacts/brief/{key}/draft", s.Handlers.Contacts.BriefDraft)
	// Changes to your Mac's Contacts app, one press each. Only allow makes macOS
	// ask, and only add and undo write.
	mux.HandleFunc("GET /api/contacts/changes", s.Handlers.Contacts.Changes)
	mux.HandleFunc("POST /api/contacts/changes/look", s.Handlers.Contacts.LookForChanges)
	mux.HandleFunc("POST /api/contacts/changes/allow", s.Handlers.Contacts.AllowContacts)
	mux.HandleFunc("POST /api/contacts/changes/privacy-settings", s.Handlers.Contacts.ContactsPrivacySettings)
	mux.HandleFunc("GET /api/contacts/changes/review", s.Handlers.Contacts.ReviewChanges)
	mux.HandleFunc("POST /api/contacts/changes/{key}/not-now", s.Handlers.Contacts.ChangeNotNow)
	mux.HandleFunc("POST /api/contacts/changes/{key}/add", s.Handlers.Contacts.AddChange)
	mux.HandleFunc("POST /api/contacts/changes/{key}/undo", s.Handlers.Contacts.UndoChange)

	mux.HandleFunc("POST /api/mcp/import", s.Handlers.MCP.ImportServersHandler)
	mux.HandleFunc("GET /api/mcp/marketplace", s.Handlers.MCP.GetMarketplaceServersHandler)
	mux.HandleFunc("GET /api/mcp/search", s.Handlers.MCP.SearchServersHandler)
	mux.HandleFunc("GET /api/mcp/registry-sources", s.Handlers.MCP.ListRegistrySourcesHandler)
	mux.HandleFunc("POST /api/mcp/registry-sources", s.Handlers.MCP.AddRegistrySourceHandler)
	mux.HandleFunc("DELETE /api/mcp/registry-sources/{id}", s.Handlers.MCP.RegistrySourcesItemHandler)
	mux.HandleFunc("POST /api/mcp/registry/refresh", s.Handlers.MCP.RefreshRegistryHandler)
}

// registerOrchestrationRoutes registers orchestration, custom workflows, notifications, events, and scheduled tasks.
func registerOrchestrationRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Orchestration Endpoints
	// =============================================================================
	mux.HandleFunc("/api/orchestration/workspace", s.Handlers.Orchestration.WorkspaceHandler)
	mux.HandleFunc("/api/orchestration/workspace/activate", s.Handlers.Orchestration.WorkspaceActivateHandler)
	mux.HandleFunc("/api/orchestration/workspace/agents", s.Handlers.Orchestration.WorkspaceAgentsHandler)
	mux.HandleFunc("/api/orchestration/workspace/station-layout", s.Handlers.Orchestration.SaveStationLayoutHandler)
	mux.HandleFunc("/api/orchestration/messages", s.Handlers.Orchestration.MessagesHandler)
	mux.HandleFunc("/api/orchestration/delegate", s.Handlers.Orchestration.DelegateHandler)
	mux.HandleFunc("/api/orchestration/dynamic-agents/approve", s.Handlers.Orchestration.DynamicAgentApprovalHandler)
	mux.HandleFunc("/api/orchestration/tasks", s.Handlers.Orchestration.TasksHandler)
	mux.HandleFunc("/api/orchestration/tasks/execute", s.Handlers.Orchestration.ExecuteTaskHandler)
	mux.HandleFunc("/api/orchestration/workflows", s.Handlers.Orchestration.WorkflowCreateHandler)
	if s.Handlers.AutoTask != nil {
		mux.HandleFunc("/api/orchestration/tasks/auto-parse", s.Handlers.AutoTask.HandleAutoTask)
		mux.HandleFunc("/api/orchestration/tasks/output-spec/suggest", s.Handlers.AutoTask.HandleOutputContractSuggestion)
		mux.HandleFunc("/api/orchestration/tasks/output-contract/telemetry", s.Handlers.AutoTask.HandleOutputContractTelemetry)
	}
	mux.HandleFunc("/api/orchestration/tasks/", s.Handlers.Orchestration.TasksPathHandler) // Handles /api/orchestration/tasks/{id} and /api/orchestration/tasks/{id}/complete
	mux.HandleFunc("/api/orchestration/backlog", s.Handlers.Orchestration.BacklogListHandler)
	// Handles /api/orchestration/backlog/{id}, /{id}/promote, /reorder, /sync
	mux.HandleFunc("/api/orchestration/backlog/", s.Handlers.Orchestration.BacklogItemPathHandler)
	mux.HandleFunc("/api/orchestration/task-results", s.Handlers.Orchestration.TaskResultsHandler)
	mux.HandleFunc("/api/orchestration/workflow/status", s.Handlers.Orchestration.WorkflowStatusHandler)
	mux.HandleFunc("/api/orchestration/workflow/stream", s.Handlers.Orchestration.WorkflowStatusStreamHandler)
	mux.HandleFunc("/api/orchestration/progress/stream", s.Handlers.Orchestration.ProgressStreamHandler)

	// Workflow template endpoints
	mux.HandleFunc("/api/orchestration/templates", s.Handlers.Orchestration.TemplatesHandler)
	mux.HandleFunc("/api/orchestration/templates/instantiate", s.Handlers.Orchestration.InstantiateTemplateHandler)

	// =============================================================================
	// Custom Workflow API Endpoints
	// =============================================================================
	// List workflows or create new workflow
	mux.HandleFunc("/api/workflows", s.Handlers.Workflow.WorkflowsHandler)
	// Get, delete specific workflow, or check agents
	mux.HandleFunc("/api/workflows/", s.Handlers.Workflow.WorkflowHandler)

	// Notification endpoints
	mux.HandleFunc("/api/orchestration/notifications", s.Handlers.Orchestration.NotificationsHandler)
	mux.HandleFunc("/api/orchestration/notifications/stream", s.Handlers.Orchestration.NotificationStreamHandler)

	// Event history endpoint
	mux.HandleFunc("/api/orchestration/events", s.Handlers.Orchestration.EventHistoryHandler)

	// Home dashboard: unified recent-activity feed across all workspaces.
	mux.HandleFunc("/api/activity/recent", s.Handlers.Orchestration.RecentActivityHandler)

	// Scheduled task endpoints
	mux.HandleFunc("/api/orchestration/scheduled-tasks", s.Handlers.Orchestration.ScheduledTasksHandler)
	mux.HandleFunc("/api/orchestration/scheduled-tasks/upcoming", s.Handlers.Orchestration.UpcomingScheduledTasksHandler)
	mux.HandleFunc("/api/orchestration/scheduled-tasks/", s.Handlers.Orchestration.ScheduledTaskHandler)
}

// registerSessionRoutes registers sessions, session files, notes, folders, workspaces, project templates, and tags.
func registerSessionRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Session Management Endpoints (including Session Files)
	// =============================================================================
	if s.Handlers.Session != nil {
		// Cleanup, stats, and bulk operations routes (must be registered before the wildcard routes)
		mux.HandleFunc("/api/sessions/cleanup", s.Handlers.Session.HandleCleanup)
		mux.HandleFunc("/api/sessions/stats", s.Handlers.Session.HandleStorageStats)
		mux.HandleFunc("/api/sessions/bulk", s.Handlers.Session.HandleBulkDeleteSessions)

		// Auto-classify route (must be registered before the wildcard routes)
		if s.Handlers.AutoClassify != nil {
			mux.HandleFunc("/api/sessions/auto-classify", s.Handlers.AutoClassify.HandleAutoClassify)
		}

		if s.Handlers.SmartInput != nil {
			mux.HandleFunc("/api/smart-input/classify", s.Handlers.SmartInput.HandleClassify)
			mux.HandleFunc("/api/smart-input/override", s.Handlers.SmartInput.HandleOverride)
		}

		// Session files use explicit Go 1.22 method+pattern routes. They are
		// strictly more specific than the "/api/sessions/" subtree below, so
		// ServeMux dispatches file requests to them and leaves session CRUD,
		// tags, and tasks to the session handler.
		if s.Handlers.SessionFiles != nil {
			fileshttp.RegisterRoutes(mux, s.Handlers.SessionFiles)
		}

		mux.HandleFunc("/api/sessions/", s.Handlers.Session.HandleSessions)
		mux.HandleFunc("/api/sessions", s.Handlers.Session.HandleSessions)

		// Notes search and bulk operations must be before the wildcard /api/notes/
		mux.HandleFunc("GET /api/workspaces/{studioID}/note-reviews", s.Handlers.Session.HandleNoteReviews)
		mux.HandleFunc("POST /api/workspaces/{studioID}/note-reviews/restore", s.Handlers.Session.RestoreNoteReview)
		mux.HandleFunc("GET /api/workspaces/{studioID}/first-look", s.Handlers.Session.ProjectFirstLook)
		mux.HandleFunc("POST /api/workspaces/{studioID}/first-look/open", s.Handlers.Session.ProjectFirstLook)
		mux.HandleFunc("POST /api/workspaces/{studioID}/first-look/decide", s.Handlers.Session.DecideProjectNotes)
		mux.HandleFunc("/api/notes/search", s.Handlers.Session.HandleNotes)
		mux.HandleFunc("/api/notes/bulk", s.Handlers.Session.HandleBulkDeleteNotes)
		// Note AI generation endpoint
		if s.Handlers.Note != nil {
			mux.HandleFunc("/api/notes/generate", s.Handlers.Note.GenerateHandler)
			mux.HandleFunc("/api/notes/assist", s.Handlers.Note.AssistHandler)
		}
		mux.HandleFunc("/api/notes/", s.Handlers.Session.HandleNotes)
		mux.HandleFunc("/api/notes", s.Handlers.Session.HandleNotes)

		// Legacy folder routes (redirect to workspace routes)
		mux.HandleFunc("/api/folders/", func(w http.ResponseWriter, r *http.Request) {
			// Check if this is a workspace notes request: /api/folders/{id}/notes[/...]
			// Match only when "notes" is the second path segment so that linked-directory
			// file paths with a "notes/" subfolder don't get misrouted here.
			trimmed := strings.TrimPrefix(r.URL.Path, "/api/folders/")
			parts := strings.Split(trimmed, "/")
			if len(parts) >= 2 && parts[1] == "notes" {
				s.Handlers.Session.HandleWorkspaceNotes(w, r)
				return
			}
			// Otherwise, handle as regular workspace request
			s.Handlers.Session.HandleWorkspaces(w, r)
		})
		mux.HandleFunc("/api/folders", s.Handlers.Session.HandleWorkspaces)

		// Group preparation is a separate consequence from project creation.
		// These static routes must be registered explicitly so the workspace
		// subtree does not interpret "group-requirement" as a workspace ID.
		mux.HandleFunc("POST /api/workspaces/group-requirement/home/review", s.Handlers.Session.ReviewGroupRequirementHome)
		mux.HandleFunc("POST /api/workspaces/group-requirement/home/commit", s.Handlers.Session.CommitGroupRequirementHome)
		// Inert read of an existing project folder chosen with the native picker.
		mux.HandleFunc("POST /api/workspaces/project-connection/review", s.Handlers.Session.ReviewProjectConnection)
		// Group Templates are a read-only projection; never a project template.
		mux.HandleFunc("GET /api/workspaces/group-templates", s.Handlers.Session.ListGroupTemplates)
		mux.HandleFunc("POST /api/workspaces/group-templates/review", s.Handlers.Session.ReviewGroupTemplateHome)
		mux.HandleFunc("POST /api/workspaces/group-templates/commit", s.Handlers.Session.CommitGroupTemplateHome)
		mux.HandleFunc("POST /api/workspaces/group-templates/observe", s.Handlers.Session.ObserveGroupTemplateHome)
		mux.HandleFunc("POST /api/workspaces/group-requirements/observe", s.Handlers.Session.ObserveWorkspaceGroupCreation)

		// Generic assistant-program routes are explicit so they cannot be
		// swallowed by the legacy workspace subtree router.
		// Exact path handlers reject other methods themselves, rather than
		// letting a wrong-method request fall into the legacy workspace router.
		mux.HandleFunc("/api/workspace-updates", s.Handlers.Session.ListWorkspaceUpdates)
		mux.HandleFunc("/api/workspaces/{workspaceID}/updates", s.Handlers.Session.GetWorkspaceUpdates)
		mux.HandleFunc("/api/workspaces/{workspaceID}/updates/seen", s.Handlers.Session.AcknowledgeWorkspaceUpdate)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program", s.Handlers.Session.GetAssistantProgram)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/group-template", s.Handlers.Session.GetGroupTemplateStatus)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/source-folders", s.Handlers.Session.GetWorkspaceSourceFolders)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/activate", s.Handlers.Session.ActivateAssistantProgram)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/hire", s.Handlers.Session.HireAssistantProgram)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/provider-upgrade", s.Handlers.Session.GetAssistantProviderUpgrade)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/provider-upgrade/review", s.Handlers.Session.ReviewAssistantProviderUpgrade)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/provider-upgrade/commit", s.Handlers.Session.CommitAssistantProviderUpgrade)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/provider-upgrade/outcome", s.Handlers.Session.OutcomeAssistantProviderUpgrade)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/roots", s.Handlers.Session.ListAssistantLibraryRoots)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/map-folders", s.Handlers.Session.GetHomeMapFolders)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/files-songs", s.Handlers.Session.GetHomeFilesSongs)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/experience", s.Handlers.Session.GetHomeExperience)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/summary", s.Handlers.Session.GetAssistantLibrarySummary)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/fill", s.Handlers.Session.FillAssistantLibrarySheet)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/readings", s.Handlers.Session.GetAssistantLibraryReadings)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/roots/{rootID}/reading/confirm", s.Handlers.Session.ConfirmAssistantLibraryReading)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/roots/{rootID}/reading/put-back", s.Handlers.Session.PutBackAssistantLibraryReading)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/roots/{rootID}/reading/clear", s.Handlers.Session.ClearAssistantLibraryReading)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/roots/{rootID}/reading/rules", s.Handlers.Session.SaveAssistantLibraryReadingRules)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/reading/ask", s.Handlers.Session.AskAssistantLibraryReading)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/roster", s.Handlers.Session.GetAssistantLibraryRoster)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/song-card", s.Handlers.Session.GetSongCard)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/arrangements/context", s.Handlers.Session.GetAssistantLibraryArrangementContext)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/arrangements/plan", s.Handlers.Session.PlanAssistantLibraryArrangement)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/arrangements/{arrangementID}/decline", s.Handlers.Session.DeclineAssistantLibraryArrangement)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/arrangements/{arrangementID}/collection-review", s.Handlers.Session.ReviewAssistantLibraryCollections)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/arrangements/{arrangementID}/collection-review/{reviewToken}", s.Handlers.Session.GetAssistantLibraryCollectionReview)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/arrangements/{arrangementID}/collection-review/{reviewToken}/candidates", s.Handlers.Session.GetAssistantLibraryCollectionCandidates)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/arrangements/{arrangementID}/collection-correction", s.Handlers.Session.CorrectAssistantLibraryCollectionProposal)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/arrangements/{arrangementID}/collection-commit", s.Handlers.Session.CommitAssistantLibraryCollections)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/collections", s.Handlers.Session.GetAssistantLibraryCollections)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/collections/{collectionID}", s.Handlers.Session.GetAssistantLibraryCollectionMembers)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/arrangements", s.Handlers.Session.GetAssistantLibraryArrangements)
		mux.HandleFunc("GET /api/assistant-program/library-homes", s.Handlers.Session.ListAssistantLibraryHomes)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/arrangements/{arrangementID}", s.Handlers.Session.GetAssistantLibraryArrangement)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/initialize/review", s.Handlers.Session.ReviewAssistantLibraryInitialize)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/initialize/commit", s.Handlers.Session.CommitAssistantLibraryInitialize)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/roots/music", s.Handlers.Session.ReviewMusicFolder)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/roots/pick", s.Handlers.Session.PickAssistantLibraryRoot)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/base-setup", s.Handlers.Session.GetAssistantLibraryBaseSetup)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/base-setup/root", s.Handlers.Session.RecordAssistantLibraryBaseSetupRoot)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/base-setup/dismiss", s.Handlers.Session.DismissAssistantLibraryBaseSetup)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/roots/pick-offer", s.Handlers.Session.PickAssistantLibraryOfferRoot)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/roots/review", s.Handlers.Session.ReviewAssistantLibraryRoot)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/roots/commit", s.Handlers.Session.CommitAssistantLibraryRoot)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/roots/{rootID}/scopes", s.Handlers.Session.ListAssistantLibraryScanScopes)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/roots/{rootID}/scans/review", s.Handlers.Session.ReviewAssistantLibraryScan)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/roots/{rootID}/scans/commit", s.Handlers.Session.CommitAssistantLibraryScan)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/roots/{rootID}/revoke/review", s.Handlers.Session.ReviewAssistantLibraryRevoke)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/roots/{rootID}/revoke/commit", s.Handlers.Session.CommitAssistantLibraryRevoke)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/linked-projects/pending", s.Handlers.Session.ListAssistantLibraryPendingLinks)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/linked-projects/{projectID}/review", s.Handlers.Session.ReviewAssistantLibraryLinkedProject)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/linked-projects/{projectID}/commit", s.Handlers.Session.CommitAssistantLibraryLinkedProject)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/queue", s.Handlers.Session.GetAssistantLibraryQueue)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/queue", s.Handlers.Session.StartAssistantLibraryQueue)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/queue/{queueID}/progress", s.Handlers.Session.ProgressAssistantLibraryQueue)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/queue/{queueID}/discard", s.Handlers.Session.DiscardAssistantLibraryQueue)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/proposals", s.Handlers.Session.ListAssistantLibraryProposals)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/proposals/{proposalID}/review", s.Handlers.Session.ReviewAssistantLibraryProposal)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/proposals/{proposalID}/commit", s.Handlers.Session.CommitAssistantLibraryProposal)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/proposals/{proposalID}/dismiss", s.Handlers.Session.DismissAssistantLibraryProposal)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/projects", s.Handlers.Session.SearchAssistantLibrary)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}", s.Handlers.Session.GetAssistantLibraryProject)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/star", s.Handlers.Session.SetAssistantLibraryStar)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/project/review", s.Handlers.Session.ReviewMusicProject)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/project/confirm", s.Handlers.Session.CommitMusicProject)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/project/options", s.Handlers.Session.MusicProjectOptions)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/project/advice-options", s.Handlers.Session.MusicAdviceOptions)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/project/advise", s.Handlers.Session.AskMusicAdvice)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/collected", s.Handlers.Session.ListMusicCollected)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/collected", s.Handlers.Session.SaveMusicCollected)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/home-pins", s.Handlers.Session.ReplaceBaseHomePin)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/base-guide", s.Handlers.Session.BaseGuide)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/base-guide", s.Handlers.Session.BaseGuide)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/base-projects", s.Handlers.Session.BaseProjects)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/collected/room", s.Handlers.Session.UpdateBaseRoom)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/collected/{noteID}/song", s.Handlers.Session.SetMusicCollectedSong)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/files", s.Handlers.Session.ListAssistantLibraryFiles)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/preview", s.Handlers.Session.PreviewAssistantLibraryFile)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/forget/review", s.Handlers.Session.ReviewAssistantLibraryForget)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/forget/commit", s.Handlers.Session.CommitAssistantLibraryForget)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/activation", s.Handlers.Session.GetAssistantLibraryActivation)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/open-in-app", s.Handlers.Session.OpenAssistantLibraryApp)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/map-group", s.Handlers.Session.MoveAssistantLibraryMapSong)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/activation/review", s.Handlers.Session.ReviewAssistantLibraryActivation)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/activation/commit", s.Handlers.Session.CommitAssistantLibraryActivation)
		// One click: the reviewed activation, the Home's shared assistant under its
		// standing consent, and the first task. Owner-only; never an agent tool.
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/open", s.Handlers.Session.OpenAssistantLibraryProject)
		// The staffing-only finish a confirmed library setup or repair runs after
		// a song is connected: the Home's shared assistant under the standing
		// consent, and nothing else. The GETs only read (no reservation, agent,
		// ticket or mode). Owner-only; never an agent tool.
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/staffing", s.Handlers.Session.GetAssistantLibraryStaffing)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/staffing", s.Handlers.Session.GetAssistantLibraryProjectStaffing)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/staffing", s.Handlers.Session.FinishAssistantLibraryProjectStaffing)
		// The same finish from the project's own page: its Home and catalog row
		// are resolved from the workspace, never named by the browser.
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/library-staffing", s.Handlers.Session.GetProjectLibraryStaffing)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/library-staffing", s.Handlers.Session.FinishProjectLibraryStaffing)
		// The Home's switch for its shared assistant (off / on / renew after a
		// plugin update) and the way back when the assistant was deleted.
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/sharing", s.Handlers.Session.SetAssistantLibrarySharing)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/sharing/assistant", s.Handlers.Session.ReAddAssistantLibrarySharing)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/sharing/offer", s.Handlers.Session.DismissAssistantLibrarySharingOffer)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/song-details/notice", s.Handlers.Session.AcknowledgeSongDetailsReaderNotice)
		// The lead's question to learn the songs: Not now stops it asking and records no consent.
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/song-details/offer", s.Handlers.Session.DismissAssistantLibrarySongDetailsOffer)
		// The Home's song-details switch: off clears every stored song fact.
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/song-details", s.Handlers.Session.SetAssistantLibrarySongDetails)
		// The Home's resource workspaces (one optional per attachment): whether
		// each can be set up and the one that exists. Reads only.
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/resource-workspaces", s.Handlers.Session.GetAssistantResourceWorkspaces)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/shared-assistant", s.Handlers.Session.SharedAssistant)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/shared-assistant", s.Handlers.Session.SharedAssistant)
		// A resource workspace's catalog (the resource catalog contract in docs/architecture):
		// owner-only; GETs read Ori's own files and call no plugin operation.
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/resource-catalog", s.Handlers.Session.GetResourceCatalog)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/resource-catalog/assistant", s.Handlers.Session.CatalogAssistant)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/resource-catalog/assistant", s.Handlers.Session.CatalogAssistant)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/resource-catalog/entries", s.Handlers.Session.ListResourceCatalogEntries)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/resource-catalog/entries/{entryID}", s.Handlers.Session.GetResourceCatalogEntry)
		mux.HandleFunc("PUT /api/workspaces/{workspaceID}/resource-catalog/entries/{entryID}/annotation", s.Handlers.Session.SetResourceCatalogAnnotation)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/resource-catalog/entries/{entryID}/annotation/move", s.Handlers.Session.MoveResourceCatalogAnnotation)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/resource-catalog/sources/review", s.Handlers.Session.ReviewResourceCatalogSources)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/resource-catalog/sources/commit", s.Handlers.Session.CommitResourceCatalogSources)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/resource-catalog/folders", s.Handlers.Session.AddResourceCatalogFolder)
		mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/resource-catalog/folders/{folderID}", s.Handlers.Session.RemoveResourceCatalogFolder)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/resource-catalog/sources/{sourceID}/withdraw/review", s.Handlers.Session.ReviewResourceCatalogWithdrawal)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/resource-catalog/sources/{sourceID}/withdraw/commit", s.Handlers.Session.CommitResourceCatalogWithdrawal)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/resource-catalog/inspections", s.Handlers.Session.StartResourceCatalogInspection)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/resource-catalog/inspections/{operationID}", s.Handlers.Session.GetResourceCatalogInspection)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/resource-catalog/inspections/{operationID}/cancel", s.Handlers.Session.CancelResourceCatalogInspection)
		// The Home profile card: owner-only on that exact Home.
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/profile", s.Handlers.Session.GetAssistantProfile)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/profile/detect", s.Handlers.Session.DetectAssistantProfile)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/profile/studio", s.Handlers.Session.SaveStudioSetup)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/profile/fields", s.Handlers.Session.SetAssistantProfileFields)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/profile/templates/review", s.Handlers.Session.ReviewAssistantProfileTemplates)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/profile/templates/commit", s.Handlers.Session.CommitAssistantProfileTemplates)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/profile/templates/forget", s.Handlers.Session.ForgetAssistantProfileTemplates)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/resume", s.Handlers.Session.GetAssistantStudioResume)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/recent-projects", s.Handlers.Session.HomeRecentProjects)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/handoff-receipts", s.Handlers.Session.ListAssistantStudioHandoffReceipts)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/sessions", s.Handlers.Session.ListAssistantStudioSessions)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/sessions/{sessionID}", s.Handlers.Session.GetAssistantStudioSession)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/sessions/goals/review", s.Handlers.Session.ReviewAssistantStudioGoal)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/sessions/goals/commit", s.Handlers.Session.CommitAssistantStudioGoal)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/sessions/{sessionID}/recaps/review", s.Handlers.Session.ReviewAssistantStudioRecap)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/sessions/{sessionID}/recaps/commit", s.Handlers.Session.CommitAssistantStudioRecap)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/fields/review", s.Handlers.Session.ReviewAssistantLibraryFields)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/projects/{entryID}/fields/commit", s.Handlers.Session.CommitAssistantLibraryFields)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/projects/fields/bulk", s.Handlers.Session.CommitAssistantLibraryBulkFields)
		// The Songs dialog's tagging round (home-songs-tagging): read it, and
		// take its passes back. Its saves are the bulk write above.
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/tags/round", s.Handlers.Session.GetAssistantLibraryTagRound)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/tags/round/ask", s.Handlers.Session.AskAssistantLibraryTags)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/tags/round/again", s.Handlers.Session.AgainAssistantLibraryTagRound)
		// Edit list (tags-by-kind 3.0): the owner's change to the Base's list of
		// tag words by kind; it never changes a song's tags.
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/tags/list", s.Handlers.Session.EditAssistantLibraryTagList)
		// The folders on this Mac follow the Songs list's groups
		// (home-songs-folders): which linked folders have something to move,
		// and the picture of one after the move.
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/folders/match", s.Handlers.Session.GetAssistantLibraryFoldersMatch)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/library/folders/match/picture", s.Handlers.Session.GetAssistantLibraryFoldersPicture)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/library/folders/match", s.Handlers.Session.PressAssistantLibraryFoldersMatch)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/portfolio", s.Handlers.Session.GetAssistantPortfolio)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/portfolio/review", s.Handlers.Session.ReviewAssistantPortfolio)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/portfolio/commit", s.Handlers.Session.CommitAssistantPortfolio)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/handoffs/review", s.Handlers.Session.ReviewAssistantHandoff)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/handoffs/commit", s.Handlers.Session.CommitAssistantHandoff)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/disconnect/review", s.Handlers.Session.ReviewAssistantDisconnect)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/disconnect/commit", s.Handlers.Session.CommitAssistantDisconnect)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/reconnect/review", s.Handlers.Session.ReviewAssistantReconnect)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/reconnect/commit", s.Handlers.Session.CommitAssistantReconnect)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/remove-home/review", s.Handlers.Session.ReviewAssistantHomeRemoval)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/remove-home/commit", s.Handlers.Session.CommitAssistantHomeRemoval)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/migration/review", s.Handlers.Session.ReviewAssistantMigration)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/migration/commit", s.Handlers.Session.CommitAssistantMigration)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/promotion/ack", s.Handlers.Session.AcknowledgeAssistantPromotion)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/assistant-program/learnings", s.Handlers.Session.GetAssistantLearnings)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/reflection", s.Handlers.Session.RunAssistantReflection)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/suggestions/generate", s.Handlers.Session.GenerateAssistantSuggestions)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/suggestions/{suggestionID}/accept", s.Handlers.Session.AcceptAssistantSuggestion)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/suggestions/{suggestionID}/dismiss", s.Handlers.Session.DismissAssistantSuggestion)
		mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/assistant-program/candidates/{candidateID}", s.Handlers.Session.EditAssistantCandidate)
		mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/assistant-program/candidates/{candidateID}", s.Handlers.Session.DeleteAssistantCandidate)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/candidates/{candidateID}/approve", s.Handlers.Session.ApproveAssistantCandidate)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/assistant-program/candidates/{candidateID}/reject", s.Handlers.Session.RejectAssistantCandidate)
		mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/assistant-program/learnings/{learningID}", s.Handlers.Session.EditAssistantLearning)
		mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/assistant-program/learnings/{learningID}", s.Handlers.Session.DeleteAssistantLearning)

		// Workspace role roster. Explicit for the same reason as the
		// assistant-program routes above: the legacy /api/workspaces/ subtree
		// router would otherwise swallow it.
		mux.HandleFunc("GET /api/workspace-team-options", s.Handlers.Session.WorkspaceTeamOptions)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/welcome/manager", s.Handlers.Session.WelcomeManager)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/welcome/plan", s.Handlers.Session.WelcomePlan)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/welcome/tickets", s.Handlers.Session.WelcomeTickets)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/welcome/tickets", s.Handlers.Session.CreateWelcomeTicket)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/welcome/focus", s.Handlers.Session.WelcomeFocus)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/welcome/focus-specialist", s.Handlers.Session.WelcomeFocusSpecialist)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/welcome/specialist", s.Handlers.Session.WelcomeSpecialist)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/roles", s.Handlers.Session.GetWorkspaceRoles)
		mux.HandleFunc("PUT /api/workspaces/{workspaceID}/roles/{roleID}", s.Handlers.Session.PutWorkspaceRole)
		mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/roles/{roleID}", s.Handlers.Session.DeleteWorkspaceRole)

		// Find Ori's own items by name for Home's Files view (read-only).
		mux.Handle(namesearchhttp.Path, s.nameSearchHandler())

		// Workspace routes (unified workspace API)
		mux.HandleFunc("/api/workspaces", s.handleWorkspaceCollectionAPI)
		mux.HandleFunc("/api/workspaces/", s.handleWorkspaceAPI)
		// All workspace runtime routes are explicit Go 1.22 method+patterns,
		// strictly more specific than the /api/workspaces/ subtree above, so
		// ServeMux dispatches them directly. Unmatched requests fall through
		// handleWorkspaceAPI to the session workspace handler (CRUD, layout).
		if s.Handlers.Workspace != nil {
			workspace.RegisterRoutes(mux, s.Handlers.Workspace)
		}

		// Closed prompt-variable vocabulary + preview (template authoring UI)
		mux.HandleFunc("GET /api/prompt-variables", s.handlePromptVariablesList)
		mux.HandleFunc("POST /api/prompt-variables/preview", s.handlePromptVariablesPreview)

		// Project template library (used by the workspace creation flow)
		mux.HandleFunc("/api/project-templates", s.handleProjectTemplates)
		mux.HandleFunc("POST /api/project-templates", s.handleProjectTemplateCreate)
		mux.HandleFunc("POST /api/project-templates/import", s.handleProjectTemplateImport)
		mux.HandleFunc("POST /api/project-templates/reveal", s.handleProjectTemplateReveal)
		mux.HandleFunc("POST /api/project-templates/{templateID}/duplicate", s.handleProjectTemplateDuplicate)
		mux.HandleFunc("POST /api/project-templates/{templateID}/variants", s.handleProjectTemplateVariantCreate)
		mux.HandleFunc("POST /api/project-templates/{templateID}/group-requirement/preview", s.handleProjectTemplateGroupRequirementPreview)
		mux.HandleFunc("POST /api/project-templates/{templateID}/plugin-recovery", s.handleBlueprintPluginRecovery)
		mux.HandleFunc("GET /api/project-templates/{templateID}/setup-quest", s.handleUserSetupQuestGet)
		mux.HandleFunc("PUT /api/project-templates/{templateID}/setup-quest", s.handleUserSetupQuestPut)
		mux.HandleFunc("POST /api/project-templates/{templateID}/setup-quest/preview", s.handleUserSetupQuestPreview)
		mux.HandleFunc("PUT /api/project-templates/{templateID}", s.handleProjectTemplateUpdate)
		mux.HandleFunc("DELETE /api/project-templates/{templateID}", s.handleProjectTemplateDelete)
		// In-app file authoring (path-jailed to the template folder)
		mux.HandleFunc("GET /api/project-templates/{templateID}/files", s.handleProjectTemplateFilesList)
		mux.HandleFunc("POST /api/project-templates/{templateID}/files", s.handleProjectTemplateFileCreate)
		mux.HandleFunc("GET /api/project-templates/{templateID}/files/content", s.handleProjectTemplateFileRead)
		mux.HandleFunc("PUT /api/project-templates/{templateID}/files/content", s.handleProjectTemplateFileWrite)
		mux.HandleFunc("POST /api/project-templates/{templateID}/files/rename", s.handleProjectTemplateFileRename)
		mux.HandleFunc("DELETE /api/project-templates/{templateID}/files", s.handleProjectTemplateFileDelete)
		// Onboarding intake block authoring
		// Default tool bindings (skills / MCP servers / plugins), applied if present at creation
		mux.HandleFunc("PUT /api/project-templates/{templateID}/tools", s.handleProjectTemplateToolsSet)
		// Agent roster (first = entry agent, rest = specialists), seeded at creation
		mux.HandleFunc("PUT /api/project-templates/{templateID}/agents", s.handleProjectTemplateAgentsSet)

		mux.HandleFunc("/api/tags", s.Handlers.Session.HandleTags)
		mux.HandleFunc("/api/tags/usage", s.Handlers.Session.HandleTagUsage)
		mux.HandleFunc("/api/tags/rename", s.Handlers.Session.HandleTagRename)
		mux.HandleFunc("/api/tags/delete", s.Handlers.Session.HandleTagDelete)
		mux.HandleFunc("/api/session-cache/stats", s.Handlers.Session.HandleCacheStats)
	}
}

// registerReviewRoutes registers conversation review endpoints.
func registerReviewRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Review System API Endpoints
	// =============================================================================
	if s.Handlers.Review != nil {
		mux.HandleFunc("/api/review/trigger", s.Handlers.Review.HandleTrigger)
		mux.HandleFunc("/api/review/status/", s.Handlers.Review.HandleStatus)
		mux.HandleFunc("/api/review/issues", s.Handlers.Review.HandleIssues)
		mux.HandleFunc("/api/review/export", s.Handlers.Review.HandleExport)
		mux.HandleFunc("/api/review/runs", s.Handlers.Review.HandleRuns)
	}
}

// registerCLIAgentRoutes registers CLI agent adapter endpoints.
func registerCLIAgentRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// CLI Agent Adapter Endpoints
	// =============================================================================
	if s.Handlers.CLIAgents != nil {
		mux.HandleFunc("/api/cli-agents", s.Handlers.CLIAgents.HandleListAgents)
		mux.HandleFunc("/api/cli-agents/tasks", s.Handlers.CLIAgents.HandleCreateTask)
		mux.HandleFunc("/api/cli-agents/tasks/", s.Handlers.CLIAgents.HandleGetTask)
	}
}

// registerWorkspaceRunRoutes registers workspace mission-run endpoints.
func registerWorkspaceRunRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Workspace Runs API Endpoints
	// =============================================================================
	if s.Handlers.WorkspaceRuns != nil {
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/runs", s.Handlers.WorkspaceRuns.CreateRun)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/runs", s.Handlers.WorkspaceRuns.ListRuns)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/runs/{runID}", s.Handlers.WorkspaceRuns.GetRun)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/runs/{runID}/stop", s.Handlers.WorkspaceRuns.StopRun)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/runs/{runID}/approve", s.Handlers.WorkspaceRuns.ApproveRun)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/runs/{runID}/reject", s.Handlers.WorkspaceRuns.RejectRun)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/runs/{runID}/artifacts", s.Handlers.WorkspaceRuns.ListArtifacts)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/runs/{runID}/trace", s.Handlers.WorkspaceRuns.ListTrace)
	}
}

// registerWorkspacePlanRoutes registers the canonical Workspace Plan API
// (tasks/prd-workspace-planning-policy.md FR-164).
//
// Workspace identity is in the path on every route, so the handler never has to
// trust a body-supplied studio_id and a Plan ID alone can never reach a record
// (FR-163, FR-167, FR-168).
func registerWorkspacePlanRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Workspace Plans API Endpoints
	// =============================================================================
	// Registered without methods on purpose. `/api/workspaces/` above is a
	// catch-all that matches every method, so a method-scoped pattern would let
	// a wrong verb fall through to it and answer with an unrelated 200 payload
	// instead of 405. Each handler owns its own method check.
	if s.Handlers.WorkspacePlans != nil {
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans", s.Handlers.WorkspacePlans.PlanCollection)
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}", s.Handlers.WorkspacePlans.PlanItem)
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/activity", s.Handlers.WorkspacePlans.GetPlanActivity)
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/archive", s.Handlers.WorkspacePlans.ArchivePlan)
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/reopen", s.Handlers.WorkspacePlans.ReopenPlan)
		// Drafting: PATCH/PUT saves a user's edit under an optimistic revision
		// token; POST asks the planner to draft or to ask questions. Neither
		// creates work (FR-29, FR-30).
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/draft", s.Handlers.WorkspacePlans.PlanDraft)
		// Review and approval. The version routes snapshot and read immutable
		// versions; approvals bind to one exact version and its content hash,
		// and this is the only route that can grant one (FR-31, FR-59, FR-70).
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/versions", s.Handlers.WorkspacePlans.PlanVersions)
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/versions/{version}", s.Handlers.WorkspacePlans.PlanVersion)
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/compare", s.Handlers.WorkspacePlans.PlanCompare)
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/decision", s.Handlers.WorkspacePlans.PlanDecision)
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/approvals", s.Handlers.WorkspacePlans.PlanApprovals)
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/revise-approved", s.Handlers.WorkspacePlans.PlanReviseApproved)
		// Materialization is separate from approval: approval is the user's
		// decision, this spends it. Separating them is what lets a retry
		// replay the original result rather than doing the work twice
		// (FR-72, FR-73).
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/materialize", s.Handlers.WorkspacePlans.PlanMaterialize)
		// Execution: start, retry, pause, resume, skip, cancel, complete, fail.
		// One route keeps the supervision verbs together and behind the same
		// ownership checks (FR-100, FR-108 through FR-121).
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/execution", s.Handlers.WorkspacePlans.PlanExecution)
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/cancel-preview", s.Handlers.WorkspacePlans.PlanCancelPreview)
		// Reconciliation: what a revision does to the work its earlier approval
		// created, and the separate confirmation of that exact preview. GET and
		// POST share a route because the confirmation is OF the preview
		// (FR-77, FR-154).
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/reconcile", s.Handlers.WorkspacePlans.PlanReconcile)
		// Reverse lookups: Task and Run detail ask which plan produced them and
		// get a compact summary that deep-links to the canonical plan route,
		// never a second editor (FR-10, FR-148, FR-149).
		// Who is executing and who is waiting. A workspace-level read, because
		// the answer is about the workspace: one plan runs, the rest queue
		// (FR-106, FR-107).
		mux.HandleFunc("/api/workspaces/{workspaceID}/plan-execution-slot", s.Handlers.WorkspacePlans.WorkspaceExecutionSlot)
		// Whether the workspace has any plan at all, active or historical: two
		// counts, no content, no retention. The chrome links to the Plans list
		// only when this says yes.
		mux.HandleFunc("/api/workspaces/{workspaceID}/plan-presence", s.Handlers.WorkspacePlans.PlanPresence)
		// Read-only capability report: what planning can actually do here, and
		// which dependencies are wired. No plan content, no prompts — safe to
		// paste into a bug report (FR-175, FR-176).
		mux.HandleFunc("/api/workspaces/{workspaceID}/plan-diagnostics", s.Handlers.WorkspacePlans.PlanDiagnostics)
		mux.HandleFunc("/api/workspaces/{workspaceID}/plan-for-task/{taskID}", s.Handlers.WorkspacePlans.PlanForTask)
		mux.HandleFunc("/api/workspaces/{workspaceID}/plan-for-run/{runID}", s.Handlers.WorkspacePlans.PlanForRun)
		// GET discloses what a revision would replace; POST performs it. The
		// user sees the collateral before it happens (FR-56).
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/revision", s.Handlers.WorkspacePlans.PlanRevision)
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/clarifications/{clarificationID}", s.Handlers.WorkspacePlans.AnswerClarification)
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/snapshots", s.Handlers.WorkspacePlans.DraftSnapshots)
		mux.HandleFunc("/api/workspaces/{workspaceID}/plans/{planID}/snapshots/{snapshotID}/recover", s.Handlers.WorkspacePlans.RecoverDraftSnapshot)
	}
}

// registerTicketRoutes registers the canonical owner-scoped Ticket API
// (tasks/prd-workspace-ticket-management.md FR-86 through FR-88).
//
// Ownership lives in the path so the route itself is the mutation authority:
// a parent workspace that rolls up a descendant's Tickets cannot mutate one
// under its own identity, because it would have to address the child's route
// to do so (FR-12, FR-90).
//
// These patterns are strictly more specific than the /api/workspaces/
// catch-all registered in registerWorkspaceRoutes, so Go's ServeMux matches
// them first. The literal /reorder segment likewise wins over the
// {ticketID} wildcard.
func registerTicketRoutes(mux *http.ServeMux, s *Server) {
	if s.Handlers.Orchestration == nil {
		return
	}

	mux.HandleFunc("GET /api/workspaces/{studioID}/tickets", s.Handlers.Orchestration.TicketCollectionHandler)
	mux.HandleFunc("POST /api/workspaces/{studioID}/tickets", s.Handlers.Orchestration.TicketCollectionHandler)

	// Collection-level reorder: atomic within one owner and one state (FR-91).
	mux.HandleFunc("POST /api/workspaces/{studioID}/tickets/reorder", s.Handlers.Orchestration.TicketReorderHandler)

	// Start this: legal moves, then one run (PRD 760 FR-27).
	mux.HandleFunc("POST /api/workspaces/{studioID}/tickets/{ticketID}/start", s.Handlers.Orchestration.TicketStartHandler)

	mux.HandleFunc("GET /api/workspaces/{studioID}/tickets/{ticketID}", s.Handlers.Orchestration.TicketItemHandler)
	mux.HandleFunc("PATCH /api/workspaces/{studioID}/tickets/{ticketID}", s.Handlers.Orchestration.TicketItemHandler)
	mux.HandleFunc("DELETE /api/workspaces/{studioID}/tickets/{ticketID}", s.Handlers.Orchestration.TicketItemHandler)

	// The only route that changes lifecycle state — never a generic context
	// patch (FR-88).
	mux.HandleFunc("POST /api/workspaces/{studioID}/tickets/{ticketID}/transition", s.Handlers.Orchestration.TicketTransitionHandler)
	// Two exceptions, each for one kind of ticket and refusing every other: Ori's own
	// backup check, and a question a goal run asked. Both close from any open state on
	// a person's press.
	mux.HandleFunc("POST /api/workspaces/{studioID}/tickets/{ticketID}/backup-check", s.Handlers.Orchestration.TicketBackupCheckHandler)
	mux.HandleFunc("POST /api/workspaces/{studioID}/tickets/{ticketID}/answer", s.Handlers.Orchestration.TicketAnswerHandler)

	// Ticket ↔ Note links (FR-77). Both directions are idempotent.
	mux.HandleFunc("GET /api/workspaces/{studioID}/tickets/{ticketID}/notes", s.Handlers.Orchestration.TicketNoteLinkHandler)
	mux.HandleFunc("POST /api/workspaces/{studioID}/tickets/{ticketID}/notes", s.Handlers.Orchestration.TicketNoteLinkHandler)
	mux.HandleFunc("DELETE /api/workspaces/{studioID}/tickets/{ticketID}/notes", s.Handlers.Orchestration.TicketNoteLinkHandler)

	// The reverse direction, plus create-from-Note (FR-73 to FR-75). These
	// read and create Tickets; they are never a second Ticket mutation
	// authority, which is why there is no PATCH here.
	mux.HandleFunc("GET /api/workspaces/{studioID}/notes/{noteID}/tickets", s.Handlers.Orchestration.TicketsForNoteHandler)
	mux.HandleFunc("POST /api/workspaces/{studioID}/notes/{noteID}/tickets", s.Handlers.Orchestration.TicketFromNoteHandler)
}

// registerTriggerRoutes registers event trigger and webhook endpoints.
func registerTriggerRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Event Triggers API Endpoints
	// =============================================================================
	if s.Handlers.Triggers != nil {
		// Public webhook ingestion (auth is the per-trigger token + optional secret).
		mux.HandleFunc("POST /api/hooks/{token}", s.Handlers.Triggers.HandleWebhook)

		// Per-workspace trigger management.
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/triggers", s.Handlers.Triggers.List)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/triggers", s.Handlers.Triggers.Create)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/triggers/{triggerID}", s.Handlers.Triggers.Get)
		mux.HandleFunc("PUT /api/workspaces/{workspaceID}/triggers/{triggerID}", s.Handlers.Triggers.Update)
		mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/triggers/{triggerID}", s.Handlers.Triggers.Delete)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/triggers/{triggerID}/enable", s.Handlers.Triggers.SetEnabled(true))
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/triggers/{triggerID}/disable", s.Handlers.Triggers.SetEnabled(false))
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/triggers/{triggerID}/regenerate-token", s.Handlers.Triggers.RegenerateToken)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/triggers/{triggerID}/test-fire", s.Handlers.Triggers.TestFire)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/triggers/{triggerID}/fires", s.Handlers.Triggers.Fires)
	}
}

// registerPersonalAssistantRoutes registers the user-owned assistant API.
func registerPersonalAssistantRoutes(mux *http.ServeMux, s *Server) {
	if s != nil && s.Handlers != nil && s.Handlers.PersonalAssistant != nil {
		mux.HandleFunc("GET /api/personal-assistant", s.Handlers.PersonalAssistant.GetState)
		mux.HandleFunc("GET /api/personal-assistant/today", s.Handlers.PersonalAssistant.GetToday)
		mux.HandleFunc("GET /api/personal-hq/review", s.Handlers.PersonalAssistant.GetReview)
		mux.HandleFunc("POST /api/personal-hq/review/reminder", s.Handlers.PersonalAssistant.ConfirmReminder)
		mux.HandleFunc("POST /api/personal-assistant/today/backup-coverage/decline", s.Handlers.PersonalAssistant.DeclineBackupCoverage)
		// A hired agent's first-look report: Start this and Not now.
		mux.HandleFunc("POST /api/personal-assistant/first-look/{taskID}/start-suggestion", s.Handlers.PersonalAssistant.StartFirstLookSuggestion)
		mux.HandleFunc("POST /api/personal-assistant/first-look/{taskID}/dismiss", s.Handlers.PersonalAssistant.DismissFirstLookSuggestion)
		// An agent hired from the Agents page reports the same way, keyed by
		// its hire: Start this, Not now, and Retry for a look that stopped.
		mux.HandleFunc("POST /api/personal-assistant/hires/{hireID}/start-suggestion", s.Handlers.PersonalAssistant.StartHireLookSuggestion)
		mux.HandleFunc("POST /api/personal-assistant/hires/{hireID}/dismiss", s.Handlers.PersonalAssistant.DismissHireLook)
		mux.HandleFunc("POST /api/personal-assistant/hires/{hireID}/retry", s.Handlers.PersonalAssistant.RetryHireLook)
		mux.HandleFunc("GET /api/personal-assistant/protection-options", s.Handlers.PersonalAssistant.GetProtectionOptions)
		// A workspace's read-only Protection fact, from the same stored reader.
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/protection", s.Handlers.PersonalAssistant.GetWorkspaceProtection)
		mux.HandleFunc("GET /api/personal-assistant/capabilities", s.Handlers.PersonalAssistant.GetCapabilities)
		mux.HandleFunc("GET /api/personal-assistant/knowledge", s.Handlers.PersonalAssistant.GetKnowledgeReview)
		mux.HandleFunc("GET /api/personal-assistant/knowledge/interview", s.Handlers.PersonalAssistant.GetKnowledgeInterview)
		mux.HandleFunc("POST /api/personal-assistant/knowledge/interview/defer", s.Handlers.PersonalAssistant.DeferKnowledgeInterview)
		mux.HandleFunc("POST /api/personal-assistant/knowledge/interview/save", s.Handlers.PersonalAssistant.SaveKnowledgeInterview)
		mux.HandleFunc("POST /api/personal-assistant/knowledge/interview/suggest", s.Handlers.PersonalAssistant.SuggestKnowledgeInterview)
		mux.HandleFunc("POST /api/personal-assistant/knowledge/folder-preview", s.Handlers.PersonalAssistant.ReviewMemoryFolder)
		mux.HandleFunc("POST /api/personal-assistant/knowledge/folder-save", s.Handlers.PersonalAssistant.SaveMemoryFolder)
		mux.HandleFunc("POST /api/personal-assistant/knowledge/provider-choice", s.handleMemoryChoice)
		mux.HandleFunc("GET /api/personal-assistant/knowledge/provider-preview", s.handleMemoryPreview)
		mux.HandleFunc("POST /api/personal-assistant/knowledge/export", s.Handlers.PersonalAssistant.ExportMemory)
		mux.HandleFunc("POST /api/personal-assistant/knowledge/explicit", s.Handlers.PersonalAssistant.SaveExplicitKnowledge)
		mux.HandleFunc("POST /api/personal-assistant/knowledge/check-saved-apps", s.Handlers.PersonalAssistant.CheckSavedAppSuggestions)
		mux.HandleFunc("POST /api/personal-assistant/knowledge/{item_id}/resume-forget", s.Handlers.PersonalAssistant.ResumeKnowledgeForget)
		mux.HandleFunc("POST /api/personal-assistant/knowledge/{item_id}/resume-operation", s.Handlers.PersonalAssistant.ResumeKnowledgeOperation)
		// Global memory: copy a fact into a workspace and track the copies.
		mux.HandleFunc("POST /api/personal-assistant/knowledge/{item_id}/copy", s.Handlers.PersonalAssistant.CopyGlobalFact)
		mux.HandleFunc("GET /api/personal-assistant/knowledge/{item_id}/copies", s.Handlers.PersonalAssistant.GetGlobalFactCopies)
		mux.HandleFunc("DELETE /api/personal-assistant/knowledge/{item_id}/copies/{workspace_id}", s.Handlers.PersonalAssistant.RemoveGlobalFactCopy)
		mux.HandleFunc("POST /api/personal-assistant/knowledge/{item_id}/{action}", s.Handlers.PersonalAssistant.MutateKnowledgeReview)
		if s.Handlers.Session != nil {
			mux.HandleFunc("POST /api/personal-assistant/music-base", s.handleMusicBase)
			mux.HandleFunc("POST /api/personal-assistant/home-categories", s.handleHomeCategories)
			mux.HandleFunc("POST /api/personal-assistant/everyday-folders", func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Cache-Control", "no-store")
				owner, ok := s.chatFolderOwner(r)
				if !ok {
					http.Error(w, "Open Quick setup locally in Ori.", http.StatusForbidden)
					return
				}
				s.Handlers.Session.HandleEverydayFolders(w, r, owner)
			})
		}
		// Hire an agent for <folder>: a server-held choice token, never a path.
		if s.Handlers.FolderAgent != nil {
			const folderAgent = "/api/personal-assistant/folder-agent"
			for _, suffix := range []string{"/{workspaceID}", "/{workspaceID}/links/{linkID}"} {
				mux.HandleFunc("POST "+folderAgent+suffix+"/music-home/{decision}", s.Handlers.FolderAgent.HomeChoice)
			}
			mux.HandleFunc("GET "+folderAgent, s.Handlers.FolderAgent.List)
			mux.HandleFunc("POST "+folderAgent+"/choose", s.Handlers.FolderAgent.Choose)
			mux.HandleFunc("POST "+folderAgent+"/start", s.Handlers.FolderAgent.Start)
			mux.HandleFunc("GET "+folderAgent+"/{workspaceID}", s.Handlers.FolderAgent.Get)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/documents-draft/setup-review", s.Handlers.FolderAgent.ReviewDocumentsSetup)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/documents-draft/setup", s.Handlers.FolderAgent.SetupDocumentsDraft)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/documents-draft/vault", s.Handlers.FolderAgent.ChooseDocumentsVault)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/documents-draft/review", s.Handlers.FolderAgent.ReviewDocumentsDraft)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/documents-draft/save", s.Handlers.FolderAgent.SaveDocumentsDraft)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/documents-draft/dismiss", s.Handlers.FolderAgent.DismissDocuments)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/documents-draft/recover", s.Handlers.FolderAgent.RecoverDocumentsResult)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/documents-draft/open", s.Handlers.FolderAgent.OpenDocumentsDraft)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/organization-convention", s.Handlers.FolderAgent.OrganizationConvention)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/organization-view", s.Handlers.FolderAgent.OrganizationView)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/organization-source", s.Handlers.FolderAgent.OrganizationSource)
			mux.HandleFunc("GET "+folderAgent+"/{workspaceID}/organization-reviews", s.Handlers.FolderAgent.OrganizationReviews)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/organization-reviews", s.Handlers.FolderAgent.OrganizationReviews)
			mux.HandleFunc("GET "+folderAgent+"/{workspaceID}/organization-preview", s.Handlers.FolderAgent.OrganizationPreview)
			mux.HandleFunc("GET "+folderAgent+"/{workspaceID}/documents-offer", s.Handlers.FolderAgent.DocumentsOffer)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/keep", s.Handlers.FolderAgent.Keep)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/look-further", s.Handlers.FolderAgent.LookFurther)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/setup", s.Handlers.FolderAgent.SetUp)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/start-next", s.Handlers.FolderAgent.StartNext)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/goal", s.Handlers.FolderAgent.Goal)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/songs", s.Handlers.FolderAgent.Songs)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/premise", s.Handlers.FolderAgent.Premise)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/plan", s.Handlers.FolderAgent.Plan)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/project-holder", s.Handlers.FolderAgent.ProjectHolder)
			mux.HandleFunc("POST "+folderAgent+"/{workspaceID}/chat/seen", s.Handlers.FolderAgent.ChatSeen)
			// A folder linked to an ordinary workspace: its own report and only
			// its own actions (link-folder-look).
			s.Handlers.FolderAgent.RegisterLinked(mux, folderAgent)
		}
		// Show me a folder: chips and offer identifiers only, never a path.
		const folderDigest = "/api/personal-assistant/folder-digest"
		mux.HandleFunc("GET "+folderDigest, s.Handlers.PersonalAssistant.GetFolderDigest)
		mux.HandleFunc("GET "+folderDigest+"/continuations", s.Handlers.PersonalAssistant.GetFolderContinuations)
		mux.HandleFunc("GET "+folderDigest+"/home-suggestions", s.Handlers.PersonalAssistant.GetFolderHomeSuggestions)
		mux.HandleFunc("POST "+folderDigest+"/prompted", s.Handlers.PersonalAssistant.PromptedFolderDigest)
		mux.HandleFunc("POST "+folderDigest+"/scan", s.Handlers.PersonalAssistant.ScanFolderDigest)
		mux.HandleFunc("POST "+folderDigest+"/picker", s.Handlers.PersonalAssistant.PickFolderDigest)
		// Ask again / Show: undo one earlier No thanks, by folder key or domain.
		mux.HandleFunc("POST "+folderDigest+"/forget", s.Handlers.PersonalAssistant.ForgetFolderDigest)
		mux.HandleFunc("POST "+folderDigest+"/offers/{offerID}/decide", s.Handlers.PersonalAssistant.DecideFolderDigest)
		mux.HandleFunc("POST "+folderDigest+"/offers/{offerID}/abandon", s.Handlers.PersonalAssistant.AbandonFolderDigest)
		mux.HandleFunc("POST "+folderDigest+"/offers/{offerID}/resolve", s.Handlers.PersonalAssistant.ResolveFolderDigest)
		mux.HandleFunc("POST "+folderDigest+"/offers/{offerID}/candidate", s.Handlers.PersonalAssistant.ChooseFolderCandidate)
		mux.HandleFunc("POST "+folderDigest+"/offers/{offerID}/review", s.Handlers.PersonalAssistant.ReviewFolderSoftware)
		mux.HandleFunc("POST "+folderDigest+"/offers/{offerID}/adjust", s.Handlers.PersonalAssistant.AdjustFolderSoftware)
		mux.HandleFunc("POST "+folderDigest+"/offers/{offerID}/structure", s.Handlers.PersonalAssistant.AdjustFolderStructure)
		mux.HandleFunc("POST "+folderDigest+"/offers/{offerID}/setup", s.Handlers.PersonalAssistant.SetupFolderDigest)
		mux.HandleFunc("POST "+folderDigest+"/offers/{offerID}/entry", s.Handlers.PersonalAssistant.ChooseFolderSetupEntry)
		mux.HandleFunc("POST "+folderDigest+"/offers/{offerID}/prerequisites", s.Handlers.PersonalAssistant.ReviewFolderPrerequisite)
		mux.HandleFunc("POST "+folderDigest+"/offers/{offerID}/existing-home", s.Handlers.PersonalAssistant.ResolveFolderExistingHome)
		mux.HandleFunc("POST "+folderDigest+"/offers/{offerID}/home-provider", s.Handlers.PersonalAssistant.SetupFolderHomeProvider)
		mux.HandleFunc("POST "+folderDigest+"/offers/{offerID}/project-selection", s.Handlers.PersonalAssistant.FolderProjectSelection)
		// Connect your second brain: vault ids and selection tokens, never a
		// path; every route refuses a request from outside Ori's own page.
		const secondBrain = "/api/personal-assistant/second-brain"
		mux.HandleFunc("GET "+secondBrain, s.Handlers.PersonalAssistant.GetSecondBrain)
		mux.HandleFunc("POST "+secondBrain+"/prompted", s.Handlers.PersonalAssistant.PromptedSecondBrain)
		mux.HandleFunc("POST "+secondBrain+"/ask", s.Handlers.PersonalAssistant.AskSecondBrain)
		mux.HandleFunc("POST "+secondBrain+"/fill-in", s.Handlers.PersonalAssistant.FillInSecondBrain)
		mux.HandleFunc("POST "+secondBrain+"/project", s.Handlers.PersonalAssistant.ProjectSecondBrain)
		mux.HandleFunc("POST "+secondBrain+"/project/skip", s.Handlers.PersonalAssistant.SkipProjectSecondBrain)
		mux.HandleFunc("POST "+secondBrain+"/week/dismiss", s.Handlers.PersonalAssistant.DismissWeekSecondBrain)
		mux.HandleFunc("POST "+secondBrain+"/nudge/dismiss", s.Handlers.PersonalAssistant.DismissNudgeSecondBrain)
		mux.HandleFunc("POST "+secondBrain+"/connect", s.Handlers.PersonalAssistant.ConnectSecondBrain)
		mux.HandleFunc("POST "+secondBrain+"/create", s.Handlers.PersonalAssistant.CreateSecondBrain)
		mux.HandleFunc("POST "+secondBrain+"/setup/retry", s.Handlers.PersonalAssistant.RetrySecondBrainSetup)
		mux.HandleFunc("PUT "+secondBrain+"/capture", s.Handlers.PersonalAssistant.UpdateCapture)
		mux.HandleFunc("POST "+secondBrain+"/inbox/decision", s.Handlers.PersonalAssistant.DecideInbox)
		mux.HandleFunc("POST "+secondBrain+"/capture", s.Handlers.PersonalAssistant.CaptureSecondBrain)
		mux.HandleFunc("GET "+secondBrain+"/look", s.Handlers.PersonalAssistant.GetSecondBrainLook)
		mux.HandleFunc("POST "+secondBrain+"/look", s.Handlers.PersonalAssistant.LookSecondBrainAgain)
		mux.HandleFunc("POST "+secondBrain+"/look/{lookID}/follow-ups", s.Handlers.PersonalAssistant.AcceptSecondBrainFollowUps)
		mux.HandleFunc("POST "+secondBrain+"/look/{lookID}/dismiss", s.Handlers.PersonalAssistant.DismissSecondBrainLook)
		mux.HandleFunc("POST "+secondBrain+"/look/{lookID}/items/{itemID}", s.Handlers.PersonalAssistant.ActOnSecondBrainItem)
		mux.HandleFunc("GET "+secondBrain+"/browse", s.Handlers.PersonalAssistant.BrowseSecondBrain)
		mux.HandleFunc("GET "+secondBrain+"/inbox", s.Handlers.PersonalAssistant.GetSecondBrainInbox)
		// Doors that are not Obsidian (Issue 776): open the folder, preview a note
		// Ori wrote, list People. A preview names one note by kind and one component.
		mux.HandleFunc("POST "+secondBrain+"/open-folder", s.Handlers.PersonalAssistant.OpenSecondBrainFolder)
		mux.HandleFunc("GET "+secondBrain+"/preview/{kind}/{name}", s.Handlers.PersonalAssistant.GetSecondBrainPreview)
		mux.HandleFunc("GET "+secondBrain+"/people", s.Handlers.PersonalAssistant.GetSecondBrainPeople)
		mux.HandleFunc("POST "+secondBrain+"/disconnect", s.Handlers.PersonalAssistant.DisconnectSecondBrain)
		mux.HandleFunc("PATCH /api/personal-assistant/working-agreement", s.Handlers.PersonalAssistant.UpdateWorkingAgreement)
		mux.HandleFunc("POST /api/personal-assistant/pause", s.Handlers.PersonalAssistant.Pause)
		mux.HandleFunc("POST /api/personal-assistant/resume", s.Handlers.PersonalAssistant.Resume)
		mux.HandleFunc("POST /api/personal-assistant/rename", s.Handlers.PersonalAssistant.Rename)
		mux.HandleFunc("POST /api/personal-assistant/hire", s.Handlers.PersonalAssistant.Hire)
		mux.HandleFunc("POST /api/personal-assistant/repair", s.Handlers.PersonalAssistant.Repair)
		// Records that do not agree: what differs, and one reviewed fix at a time.
		mux.HandleFunc("GET /api/personal-assistant/repair/diagnosis", s.Handlers.PersonalAssistant.GetRepairDiagnosis)
		mux.HandleFunc("POST /api/personal-assistant/repair/resolve", s.Handlers.PersonalAssistant.ResolveRepair)
		// The confirmed consequence of the guided Map walkthrough. The legacy
		// POST /api/personal-hq/setup route stays exactly as it was.
		mux.HandleFunc("POST /api/personal-assistant/hq", s.Handlers.PersonalAssistant.SetupHQ)
		mux.HandleFunc("GET /api/personal-assistant/hq/folder", s.Handlers.PersonalAssistant.ReviewHQFolder)
		mux.HandleFunc("POST /api/personal-assistant/hq/folder", s.Handlers.PersonalAssistant.ChangeHQFolder)
		mux.HandleFunc("GET /api/personal-assistant/first-assignment", s.Handlers.PersonalAssistant.GetFirstAssignment)
		mux.HandleFunc("POST /api/personal-assistant/first-assignment/preview", s.Handlers.PersonalAssistant.PreviewFirstAssignment)
		mux.HandleFunc("POST /api/personal-assistant/first-assignment/apply", s.Handlers.PersonalAssistant.ApplyFirstAssignment)
	}
}

// registerSetupJourneyRoutes exposes the assistant alias and owner-scoped
// quest entry points. A plugin/quest ID selects inert installed metadata, never
// the current user, a download source, or a permission scope.
func registerSetupJourneyRoutes(mux *http.ServeMux, s *Server) {
	if s == nil || s.Handlers == nil || s.Handlers.SetupJourney == nil {
		return
	}
	handler := s.Handlers.SetupJourney
	mux.HandleFunc("GET /api/setup-quests", handler.ListQuests)
	const questRoot = "/api/setup-quests/{pluginID}/{questID}"
	mux.HandleFunc("GET "+questRoot, handler.ScopeQuest((*setupjourneyhttp.Handler).GetRoot))
	mux.HandleFunc("GET "+questRoot+"/runs/{runID}", handler.ScopeQuest((*setupjourneyhttp.Handler).GetRun))
	mux.HandleFunc("POST "+questRoot+"/open", handler.ScopeQuest((*setupjourneyhttp.Handler).OpenRoot))
	mux.HandleFunc("POST "+questRoot+"/runs/{runID}/open", handler.ScopeQuest((*setupjourneyhttp.Handler).OpenRun))
	mux.HandleFunc("POST "+questRoot+"/dismiss", handler.ScopeQuest((*setupjourneyhttp.Handler).DismissRoot))
	mux.HandleFunc("POST "+questRoot+"/restart", handler.ScopeQuest((*setupjourneyhttp.Handler).RestartRoot))
	mux.HandleFunc("POST "+questRoot+"/runs/{runID}/dismiss", handler.ScopeQuest((*setupjourneyhttp.Handler).DismissRun))
	mux.HandleFunc("POST "+questRoot+"/children", handler.ScopeQuest((*setupjourneyhttp.Handler).CreateChild))
	mux.HandleFunc("POST "+questRoot+"/runs/{runID}/actions/{actionID}", handler.ScopeQuest((*setupjourneyhttp.Handler).Mutate))
	const userQuestRoot = "/api/user-template-setup-quests/{templateID}/{attachmentID}"
	mux.HandleFunc("GET "+userQuestRoot, handler.ScopeUserTemplateQuest((*setupjourneyhttp.Handler).GetRoot))
	mux.HandleFunc("GET "+userQuestRoot+"/runs/{runID}", handler.ScopeUserTemplateQuest((*setupjourneyhttp.Handler).GetRun))
	mux.HandleFunc("POST "+userQuestRoot+"/open", handler.ScopeUserTemplateQuest((*setupjourneyhttp.Handler).OpenRoot))
	mux.HandleFunc("POST "+userQuestRoot+"/runs/{runID}/open", handler.ScopeUserTemplateQuest((*setupjourneyhttp.Handler).OpenRun))
	mux.HandleFunc("POST "+userQuestRoot+"/dismiss", handler.ScopeUserTemplateQuest((*setupjourneyhttp.Handler).DismissRoot))
	mux.HandleFunc("POST "+userQuestRoot+"/runs/{runID}/dismiss", handler.ScopeUserTemplateQuest((*setupjourneyhttp.Handler).DismissRun))
	mux.HandleFunc("POST "+userQuestRoot+"/children", handler.ScopeUserTemplateQuest((*setupjourneyhttp.Handler).CreateChild))
	mux.HandleFunc("POST "+userQuestRoot+"/runs/{runID}/actions/{actionID}", handler.ScopeUserTemplateQuest((*setupjourneyhttp.Handler).Mutate))
	// Host-compiled quests: embedded account-link quests and the generated
	// install quest per reviewed integration. Neither shape has child runs, so
	// that route is not registered.
	const hostQuestRoot = "/api/host-setup-quests/{questID}"
	mux.HandleFunc("GET "+hostQuestRoot, handler.ScopeHostQuest((*setupjourneyhttp.Handler).GetRoot))
	mux.HandleFunc("GET "+hostQuestRoot+"/status", handler.ScopeHostQuest((*setupjourneyhttp.Handler).Status))
	mux.HandleFunc("GET "+hostQuestRoot+"/runs/{runID}", handler.ScopeHostQuest((*setupjourneyhttp.Handler).GetRun))
	mux.HandleFunc("POST "+hostQuestRoot+"/open", handler.ScopeHostQuest((*setupjourneyhttp.Handler).OpenRoot))
	mux.HandleFunc("POST "+hostQuestRoot+"/runs/{runID}/open", handler.ScopeHostQuest((*setupjourneyhttp.Handler).OpenRun))
	mux.HandleFunc("POST "+hostQuestRoot+"/dismiss", handler.ScopeHostQuest((*setupjourneyhttp.Handler).DismissRoot))
	mux.HandleFunc("POST "+hostQuestRoot+"/restart", handler.ScopeHostQuest((*setupjourneyhttp.Handler).RestartRoot))
	mux.HandleFunc("POST "+hostQuestRoot+"/runs/{runID}/dismiss", handler.ScopeHostQuest((*setupjourneyhttp.Handler).DismissRun))
	mux.HandleFunc("POST "+hostQuestRoot+"/runs/{runID}/actions/{actionID}", handler.ScopeHostQuest((*setupjourneyhttp.Handler).Mutate))
	mux.HandleFunc("GET /api/personal-assistant/setup-journey", handler.GetRoot)
	mux.HandleFunc("GET /api/personal-assistant/setup-journey/runs/{runID}", handler.GetRun)
	mux.HandleFunc("POST /api/personal-assistant/setup-journey/open", handler.OpenRoot)
	mux.HandleFunc("POST /api/personal-assistant/setup-journey/runs/{runID}/open", handler.OpenRun)
	mux.HandleFunc("POST /api/personal-assistant/setup-journey/dismiss", handler.DismissRoot)
	// Start over for an incompatible saved declaration. User-template quests
	// have no restart route; removing and recreating the quest resets them.
	mux.HandleFunc("POST /api/personal-assistant/setup-journey/restart", handler.RestartRoot)
	mux.HandleFunc("POST /api/personal-assistant/setup-journey/runs/{runID}/dismiss", handler.DismissRun)
	mux.HandleFunc("POST /api/personal-assistant/setup-journey/children", handler.CreateChild)
	mux.HandleFunc("POST /api/personal-assistant/setup-journey/runs/{runID}/actions/{actionID}", handler.Mutate)
}

func registerSampleLibraryRoutes(mux *http.ServeMux, s *Server) {
	if s == nil || s.Handlers == nil || s.Handlers.SampleLibrary == nil {
		return
	}
	h := s.Handlers.SampleLibrary
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/sample-library", h.GetState)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/sample-library/search", h.Search)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/sample-library/find", h.FindForProject)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/sample-library/questions", h.DelegateQuestion)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/sample-library/collections", h.Collections)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/sample-library/collections", h.CreateCollection)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/sample-library/collections/review", h.ReviewCollection)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/sample-library/collections/{collectionID}/members/review", h.ReviewCollectionMember)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/sample-library/collections/{collectionID}/members", h.AddCollectionMember)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/sample-library/entries/{entryID}/annotation/review", h.ReviewAnnotation)
	mux.HandleFunc("PUT /api/workspaces/{workspaceID}/sample-library/entries/{entryID}/annotation", h.SetAnnotation)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/sample-library/copies/review", h.ReviewCopy)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/sample-library/copies/commit", h.CommitCopy)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/sample-library/roots/review", h.ReviewRoot)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/sample-library/roots/commit", h.CommitRoot)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/sample-library/roots/{rootID}/analysis/review", h.ReviewAnalysis)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/sample-library/roots/{rootID}/analysis/commit", h.CommitAnalysis)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/sample-library/roots/{rootID}/revoke/review", h.ReviewRevocation)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/sample-library/roots/{rootID}/revoke/commit", h.CommitRevocation)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/sample-library/roots/{rootID}/index", h.Index)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/sample-library/roots/{rootID}/entries", h.Entries)
}

// registerPersonalHQRoutes registers Personal HQ status/designation endpoints.
func registerPersonalHQRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Personal HQ Endpoints
	// =============================================================================
	if s.Handlers.PersonalHQ != nil {
		mux.HandleFunc("GET /api/personal-hq/status", s.Handlers.PersonalHQ.Status)
		mux.HandleFunc("POST /api/personal-hq/onboarding-state", s.Handlers.PersonalHQ.SetOnboardingState)
		mux.HandleFunc("POST /api/personal-hq/stations", s.Handlers.PersonalHQ.BuildStation)
		mux.HandleFunc("POST /api/personal-hq/first-visit-state", s.Handlers.PersonalHQ.SetFirstVisitState)
		mux.HandleFunc("POST /api/personal-hq/setup", s.Handlers.PersonalHQ.Setup)
		mux.HandleFunc("POST /api/personal-hq/designate", s.Handlers.PersonalHQ.Designate)
		mux.HandleFunc("POST /api/personal-hq/replace", s.Handlers.PersonalHQ.Replace)
		mux.HandleFunc("POST /api/personal-hq/clear", s.Handlers.PersonalHQ.Clear)
		mux.HandleFunc("GET /api/personal-hq/watchtower", s.Handlers.PersonalHQ.Watchtower)
		mux.HandleFunc("GET /api/personal-hq/upgrade/preview", s.Handlers.PersonalHQ.UpgradePreview)
		mux.HandleFunc("POST /api/personal-hq/upgrade/apply", s.Handlers.PersonalHQ.UpgradeApply)
		mux.HandleFunc("GET /api/personal-hq/email/status", s.Handlers.PersonalHQ.MailboxStatusHandler)
		mux.HandleFunc("POST /api/personal-hq/email/link", s.Handlers.PersonalHQ.LinkMailbox)
		mux.HandleFunc("POST /api/personal-hq/email/unlink", s.Handlers.PersonalHQ.UnlinkMailbox)
		// Workspace-scoped email linking (Email Ops spin-off): the same shared
		// service, targeting any workspace the user owns rather than the
		// designated HQ. More specific than the /api/workspaces/ catch-all, so
		// these ServeMux patterns win.
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/email/status", s.Handlers.PersonalHQ.WorkspaceMailboxStatusHandler)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/email/link", s.Handlers.PersonalHQ.WorkspaceLinkMailbox)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/email/unlink", s.Handlers.PersonalHQ.WorkspaceUnlinkMailbox)
		// The "Needs you" list for a workspace's linked mailbox.
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/email/needs-you", s.Handlers.PersonalHQ.WorkspaceNeedsYou)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/email/needs-you/mark", s.Handlers.PersonalHQ.WorkspaceNeedsYouMark)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/email/needs-you/track", s.Handlers.PersonalHQ.WorkspaceNeedsYouTrack)
		// Email Ops portal status for the HQ email station (presence + open
		// follow-up count badge).
		mux.HandleFunc("GET /api/personal-hq/email-ops", s.Handlers.PersonalHQ.EmailOpsStatusHandler)
		// A workspace's own open follow-ups, for its management panel (Email Ops).
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/followups", s.Handlers.PersonalHQ.WorkspaceFollowUps)
		mux.HandleFunc("POST /api/personal-hq/mail/draft", s.Handlers.PersonalHQ.DraftReply)
		mux.HandleFunc("GET /api/personal-hq/mail/proposals", s.Handlers.PersonalHQ.ListProposals)
		mux.HandleFunc("POST /api/personal-hq/mail/edit", s.Handlers.PersonalHQ.EditReply)
		mux.HandleFunc("POST /api/personal-hq/mail/cancel", s.Handlers.PersonalHQ.CancelReply)
		mux.HandleFunc("POST /api/personal-hq/mail/confirm", s.Handlers.PersonalHQ.ConfirmSend)
		mux.HandleFunc("GET /api/personal-hq/followups", s.Handlers.PersonalHQ.ListFollowUps)
		mux.HandleFunc("GET /api/personal-hq/followups/home", s.Handlers.PersonalHQ.HomeFollowUps)
		mux.HandleFunc("GET /api/personal-hq/followups/item", s.Handlers.PersonalHQ.GetFollowUp)
		mux.HandleFunc("POST /api/personal-hq/followups/ticket", s.Handlers.PersonalHQ.MakeTicketFromFollowUp)
		mux.HandleFunc("POST /api/personal-hq/followups", s.Handlers.PersonalHQ.CreateFollowUp)
		mux.HandleFunc("POST /api/personal-hq/followups/confirm", s.Handlers.PersonalHQ.ConfirmFollowUp)
		mux.HandleFunc("POST /api/personal-hq/followups/edit", s.Handlers.PersonalHQ.EditFollowUp)
		mux.HandleFunc("POST /api/personal-hq/followups/snooze", s.Handlers.PersonalHQ.SnoozeFollowUp)
		mux.HandleFunc("POST /api/personal-hq/followups/complete", s.Handlers.PersonalHQ.CompleteFollowUp)
		mux.HandleFunc("POST /api/personal-hq/followups/dismiss", s.Handlers.PersonalHQ.DismissFollowUp)
		mux.HandleFunc("POST /api/personal-hq/followups/reopen", s.Handlers.PersonalHQ.ReopenFollowUp)
		mux.HandleFunc("GET /api/personal-hq/journal/propose", s.Handlers.PersonalHQ.ProposeJournal)
		mux.HandleFunc("POST /api/personal-hq/journal/save", s.Handlers.PersonalHQ.SaveJournal)
		mux.HandleFunc("POST /api/personal-hq/journal/dismiss", s.Handlers.PersonalHQ.DismissJournal)
	}
}

// registerDailyBriefRoutes registers Personal HQ Daily Brief endpoints.
func registerDailyBriefRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Daily Brief Endpoints
	// =============================================================================
	if s.Handlers.DailyBrief != nil {
		mux.HandleFunc("GET /api/personal-hq/brief/config", s.Handlers.DailyBrief.GetConfig)
		mux.HandleFunc("PUT /api/personal-hq/brief/config", s.Handlers.DailyBrief.UpdateConfig)
		mux.HandleFunc("GET /api/personal-hq/brief/current", s.Handlers.DailyBrief.GetCurrent)
		mux.HandleFunc("GET /api/personal-hq/brief/history", s.Handlers.DailyBrief.GetHistory)
		mux.HandleFunc("GET /api/personal-hq/brief/status", s.Handlers.DailyBrief.GetStatus)
		mux.HandleFunc("POST /api/personal-hq/brief/open", s.Handlers.DailyBrief.RequestFirstOpen)
		mux.HandleFunc("POST /api/personal-hq/brief/refresh", s.Handlers.DailyBrief.RequestRefresh)
		mux.HandleFunc("POST /api/personal-hq/brief/seen", s.Handlers.DailyBrief.MarkSeen)
		// The brief's weather: one town, a daily forecast or a rain window,
		// off until the user adds it. A schedule change is its own request.
		// Like Heading out, the lookup sends typed text to an outside provider
		// and the rest change brief settings: same-origin requests only.
		weather := http.NewCrossOriginProtection()
		local := func(handler http.HandlerFunc) http.Handler { return weather.Handler(handler) }
		mux.HandleFunc("GET /api/personal-hq/brief/weather", s.Handlers.DailyBrief.GetWeather)
		mux.Handle("PUT /api/personal-hq/brief/weather", local(s.Handlers.DailyBrief.SaveWeather))
		mux.Handle("DELETE /api/personal-hq/brief/weather", local(s.Handlers.DailyBrief.TurnOffWeather))
		mux.Handle("POST /api/personal-hq/brief/weather/lookup", local(s.Handlers.DailyBrief.LookupWeatherPlace))
		mux.Handle("POST /api/personal-hq/brief/weather/preview", local(s.Handlers.DailyBrief.PreviewWeather))
		mux.Handle("POST /api/personal-hq/brief/weather/invitation", local(s.Handlers.DailyBrief.DismissWeatherInvitation))
		mux.Handle("POST /api/personal-hq/brief/schedule-change", local(s.Handlers.DailyBrief.ApplyScheduleChange))
		// A workspace's own brief history, readable when it is not the HQ
		// here (e.g. imported with its history as a workspace only).
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/daily-briefs", s.Handlers.DailyBrief.GetWorkspaceHistory)
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/daily-briefs/{revisionID}", s.Handlers.DailyBrief.GetWorkspaceRevision)
	}
}

// registerWorkspaceMemoryRoutes registers workspace MEMORY.md endpoints.
func registerWorkspaceMemoryRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Workspace Memory (MEMORY.md) Endpoints
	// =============================================================================
	if s.Handlers.WorkspaceMemory != nil {
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/memory", s.Handlers.WorkspaceMemory.GetMemory)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/memory/entries", s.Handlers.WorkspaceMemory.AddEntry)
		mux.HandleFunc("PUT /api/workspaces/{workspaceID}/memory/entries/{index}", s.Handlers.WorkspaceMemory.UpdateEntry)
		mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/memory/entries/{index}", s.Handlers.WorkspaceMemory.DeleteEntry)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/memory/entries/{index}/promote", s.Handlers.WorkspaceMemory.PromoteEntry)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/memory/entries/{index}/make-rule", s.Handlers.WorkspaceMemory.MakeRule)
		mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/memory/settings", s.Handlers.WorkspaceMemory.UpdateSettings)
		// Rules: owner-only lines of MEMORY.md (PRD workspace-rules FR17–FR22).
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/memory/suggestions/{proposalID}/accept", s.Handlers.WorkspaceMemory.AcceptSuggestion)
		mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/memory/suggestions/{proposalID}", s.Handlers.WorkspaceMemory.DismissSuggestion)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/memory/rules/review", s.Handlers.WorkspaceMemory.ReviewRules)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/memory/rules", s.Handlers.WorkspaceMemory.AddRule)
		mux.HandleFunc("PUT /api/workspaces/{workspaceID}/memory/rules/{index}", s.Handlers.WorkspaceMemory.UpdateRule)
		mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/memory/rules/{index}", s.Handlers.WorkspaceMemory.RemoveRule)
		mux.HandleFunc("POST /api/workspaces/{workspaceID}/memory/rules/{index}/approve", s.Handlers.WorkspaceMemory.ApproveRule)
	}
}

// registerExternalMemoryRoutes registers the Profile page's Connected memory
// endpoints over the read-only mirror of other agents' memory.
func registerExternalMemoryRoutes(mux *http.ServeMux, s *Server) {
	if s.Handlers.ExternalMemory == nil {
		return
	}
	mux.HandleFunc("GET /api/external-memory/sources", s.Handlers.ExternalMemory.GetSources)
	mux.HandleFunc("PATCH /api/external-memory/sources/{source}", s.Handlers.ExternalMemory.PatchSource)
	mux.HandleFunc("POST /api/external-memory/sources/claude_account/paste", s.Handlers.ExternalMemory.PasteClaudeAccount)
	mux.HandleFunc("GET /api/external-memory/export/claude", s.Handlers.ExternalMemory.GetClaudeExport)
	mux.HandleFunc("POST /api/external-memory/sync", s.Handlers.ExternalMemory.Sync)
	mux.HandleFunc("GET /api/external-memory/entries", s.Handlers.ExternalMemory.GetEntries)
	mux.HandleFunc("POST /api/external-memory/entries/{id}/promote", s.Handlers.ExternalMemory.PromoteEntry)
}

// registerWorkspaceCapabilityRoutes registers the workspace-scoped built-in
// capability catalog and install endpoints. A nil handler (capabilities failed
// to wire) simply registers nothing, leaving the rest of the API intact.
func registerWorkspaceCapabilityRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Workspace Capability Endpoints
	// =============================================================================
	s.Handlers.WorkspaceCapabilities.Register(mux)
}

// registerWorkspaceMapRoutes registers the current user's coordinate-map layout
// endpoints.
//
// These live at /api/workspace-map/layout, deliberately outside
// /api/workspaces/{id}/layout: that route serves one workspace's internal
// Canvas, while this one serves the user's arrangement of all of them. Sharing a
// path would have made "layout" mean two different things depending on where you
// stood (#292 FR-104).
//
// A nil handler (the map failed to wire) registers nothing, so the Map falls
// back to read-only deterministic placement rather than taking the API down.
// registerWorkspaceSurfaceRoutes registers one generic route set. Contributions
// are data in the shared registry and never add their own ServeMux patterns.
func registerWorkspaceSurfaceRoutes(mux *http.ServeMux, s *Server) {
	if s.Handlers.WorkspaceSurfaces == nil {
		return
	}
	s.Handlers.WorkspaceSurfaces.Register(mux)
}

func registerWorkspaceMapRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Workspace Map Layout Endpoints (current user)
	// =============================================================================
	s.Handlers.WorkspaceMap.Register(mux)

	// The task-run show's live activity feed: one snapshot and one stream for
	// every workspace, so Home holds a single connection however many are
	// working (task-run-show FR2, FR3). The handler answers 404 itself when
	// ORI_MAP_SHOW_ENABLED is off, so the flag is read per request.
	s.Handlers.MapActivity.Register(mux)
}

// registerAgentMapRoutes registers the current user's agent-map layout
// endpoints at /api/agent-map/layout.
//
// Deliberately outside /api/agents/: that prefix is the agent record API, and
// nothing under this one can change an agent — only where its tile sits
// (agents-page-ux FR-56).
//
// A nil handler (the map failed to wire) registers nothing, so the Map falls
// back to read-only automatic placement rather than taking the API down.
func registerAgentMapRoutes(mux *http.ServeMux, s *Server) {
	s.Handlers.AgentMap.Register(mux)
}

// registerRuntimeCapabilityRoutes registers the one generalized operating-mode,
// status, action, verification, and grant-delegation surface.
func registerRuntimeCapabilityRoutes(mux *http.ServeMux, s *Server) {
	if s.Handlers.RuntimeCapabilities == nil {
		return
	}
	s.Handlers.RuntimeCapabilities.Register(mux)
}

// registerSetupWizardRoutes registers the workspace-scoped blueprint Setup
// Wizard endpoints. One set of routes serves every wizard-enabled blueprint;
// there is no per-blueprint setup API.
func registerSetupWizardRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Blueprint Setup Wizard Endpoints
	// =============================================================================
	s.Handlers.SetupWizard.Register(mux)
}

// registerBlueprintIntakeRoutes registers workspace-scoped source collection
// and consent endpoints for the generic blueprint intake flow.
func registerBlueprintIntakeRoutes(mux *http.ServeMux, s *Server) {
	if s.Handlers.BlueprintIntake == nil {
		return
	}
	s.Handlers.BlueprintIntake.Register(mux)
}

// registerExternalAgentRoutes registers external agent (Claude Code / Codex) endpoints.
func registerExternalAgentRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// External Agents (Claude Code, Codex) Endpoints
	// =============================================================================
	if s.Handlers.ExternalAgents != nil {
		mux.HandleFunc("/api/external-agents", s.Handlers.ExternalAgents.GetAll)
		mux.HandleFunc("/api/external-agents/claude", s.Handlers.ExternalAgents.GetClaude)
		mux.HandleFunc("/api/external-agents/codex", s.Handlers.ExternalAgents.GetCodex)
		mux.HandleFunc("/api/external-agents/refresh", s.Handlers.ExternalAgents.Refresh)
	}
}

// registerSkillsRoutes registers skills endpoints.
func registerSkillsRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Skills Endpoints
	// =============================================================================
	if s.Handlers.Skills != nil {
		mux.HandleFunc("/api/skills", s.Handlers.Skills.List)
		mux.HandleFunc("/api/skills/", s.Handlers.Skills.Handle)
		// One-time import of ~/.agents/skills into the Workspace Directory's
		// Skills folder.
		mux.HandleFunc("GET /api/skills/import/candidates", s.Handlers.Skills.ImportCandidates)
		mux.HandleFunc("POST /api/skills/import", s.Handlers.Skills.Import)
		mux.HandleFunc("POST /api/skills/import/dismiss", s.Handlers.Skills.DismissImport)
	}

	// =============================================================================
	// Character Catalog (read-only)
	// =============================================================================
	// One GET route and nothing else. Character assignment lives on the agent
	// endpoints, which validate the ID against this same catalog (FR-71).
	if s.Handlers.Characters != nil {
		mux.HandleFunc("/api/characters", s.Handlers.Characters.ServeCatalog)
	}

	// =============================================================================
	// Ori Guide (setup and navigation only)
	// =============================================================================
	// Separate from the Home work surface by construction: this handler's action
	// type cannot express a mutation and it holds no dependency able to perform
	// one. Work requests come back as a handoff, never as an execution.
	if s.Handlers.OriGuide != nil {
		mux.Handle("/api/ori-guide", s.Handlers.OriGuide)
	}
}

// registerPluginRoutes registers plugin bundle endpoints.
func registerPluginRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Plugin Endpoints (Claude Code / Codex-compatible bundles)
	// =============================================================================
	if s.Handlers.Plugin != nil {
		mux.HandleFunc("GET /api/plugins", s.Handlers.Plugin.ListHandler)
		mux.HandleFunc("GET /api/plugins/updates", s.Handlers.Plugin.UpdateStatusHandler)
		mux.HandleFunc("GET /api/plugins/workspace-list", s.Handlers.Plugin.WorkspaceListHandler)
		mux.HandleFunc("POST /api/plugins/workspace-list/skip", s.Handlers.Plugin.SkipHandler)
		mux.HandleFunc("POST /api/plugins/install", s.Handlers.Plugin.InstallHandler)
		mux.HandleFunc("GET /api/plugins/marketplaces", s.Handlers.Plugin.MarketplacesHandler)
		mux.HandleFunc("POST /api/plugins/marketplaces", s.Handlers.Plugin.MarketplacesHandler)
		mux.HandleFunc("POST /api/plugins/marketplaces/install", s.Handlers.Plugin.MarketplaceInstallHandler)
		mux.HandleFunc("DELETE /api/plugins/{name}", s.Handlers.Plugin.UninstallHandler)
		mux.HandleFunc("POST /api/plugins/{name}/enable", s.Handlers.Plugin.SetEnabledHandler(true))
		mux.HandleFunc("POST /api/plugins/{name}/disable", s.Handlers.Plugin.SetEnabledHandler(false))
		mux.HandleFunc("POST /api/plugins/{name}/update", s.Handlers.Plugin.UpdateHandler)
		// Keys the user gives Ori for a plugin dashboard's outside requests.
		// They are entered here, on Ori's own screens, and never returned.
		mux.HandleFunc("GET /api/plugins/{name}/keys", s.Handlers.Plugin.KeysHandler)
		mux.HandleFunc("PUT /api/plugins/{name}/keys/{key}", s.Handlers.Plugin.PutKeyHandler)
		mux.HandleFunc("DELETE /api/plugins/{name}/keys/{key}", s.Handlers.Plugin.DeleteKeyHandler)
		// What a plugin's page asked Ori to fetch: the newest 200 requests.
		mux.HandleFunc("GET /api/plugins/{name}/requests", s.Handlers.Plugin.RequestsHandler)
		// The reviewed Home package upgrade, addressed by plugin so Update can
		// review and apply it in place. Same service and contract as the Home
		// page's provider-upgrade routes.
		if s.Handlers.Session != nil {
			mux.HandleFunc("GET /api/plugins/{name}/home-upgrade", s.Handlers.Session.GetPluginHomeUpgrade)
			mux.HandleFunc("POST /api/plugins/{name}/home-upgrade/review", s.Handlers.Session.ReviewPluginHomeUpgrade)
			mux.HandleFunc("POST /api/plugins/{name}/home-upgrade/commit", s.Handlers.Session.CommitPluginHomeUpgrade)
			mux.HandleFunc("POST /api/plugins/{name}/home-upgrade/outcome", s.Handlers.Session.OutcomePluginHomeUpgrade)
		}
	}
}

// registerFolderPickerRoutes registers folder picker launcher endpoints.
func registerFolderPickerRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Folder Picker Launcher
	// =============================================================================
	mux.HandleFunc("/api/launch-folder-picker", s.Handlers.Workspace.LaunchFolderPicker)
	mux.HandleFunc("/api/folder-picker/select-path", s.Handlers.Workspace.SelectFolderPath)
}

// registerWorkspaceRuntimeRoutes registers workspace runtime subresources: MCP/skill bindings, agent access, mission, native-MCP.
func registerWorkspaceRuntimeRoutes(mux *http.ServeMux, s *Server) {
	// =============================================================================
	// Workspace Runtime API Endpoints
	// =============================================================================
	// MCP binding routes (Go 1.22+ method patterns)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/mcp-bindings", s.Handlers.Workspace.CreateMCPBinding)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/mcp-bindings", s.Handlers.Workspace.ListMCPBindings)
	mux.Handle("POST /api/workspaces/{workspaceID}/mcp-bindings/{bindingID}/delete-tools", http.NewCrossOriginProtection().Handler(http.HandlerFunc(s.Handlers.Workspace.SetDeleteTool)))
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/mcp-bindings/{bindingID}/ask-again", s.Handlers.Workspace.AskAgain)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/mcp-bindings/{bindingID}", s.Handlers.Workspace.GetMCPBinding)
	mux.HandleFunc("PUT /api/workspaces/{workspaceID}/mcp-bindings/{bindingID}", s.Handlers.Workspace.UpdateMCPBinding)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/mcp-bindings/{bindingID}", s.Handlers.Workspace.UpdateMCPBinding)
	mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/mcp-bindings/{bindingID}", s.Handlers.Workspace.DeleteMCPBinding)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/dependency-actions", s.Handlers.Workspace.ResolveDependencyAction)

	// Agent MCP access routes
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/agent-mcp-access", s.Handlers.Workspace.ListAgentMCPAccess)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/agent-mcp-access/{agentInstanceID}", s.Handlers.Workspace.GetAgentMCPAccessEntry)
	mux.HandleFunc("PUT /api/workspaces/{workspaceID}/agent-mcp-access/{agentInstanceID}", s.Handlers.Workspace.UpdateAgentMCPAccess)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/agent-mcp-access/{agentInstanceID}", s.Handlers.Workspace.UpdateAgentMCPAccess)
	mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/agent-mcp-access/{agentInstanceID}", s.Handlers.Workspace.DeleteAgentMCPAccess)

	// Skill binding routes
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/skill-bindings", s.Handlers.Workspace.CreateSkillBinding)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/skill-bindings", s.Handlers.Workspace.ListSkillBindings)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/skill-bindings/{bindingID}", s.Handlers.Workspace.GetSkillBindingByID)
	mux.HandleFunc("PUT /api/workspaces/{workspaceID}/skill-bindings/{bindingID}", s.Handlers.Workspace.UpdateSkillBinding)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/skill-bindings/{bindingID}", s.Handlers.Workspace.UpdateSkillBinding)
	mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/skill-bindings/{bindingID}", s.Handlers.Workspace.DeleteSkillBinding)

	// Named Toolbox routes — the explicit, versioned capability recipes a
	// workspace owns, and the pinned assignment each stable agent instance
	// carries (PRD FR-8, FR-15, FR-37). Read-only in V1 group 1; creation,
	// versioning, preview, and the atomic use operation land with the Workshop
	// surface.
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/toolboxes", s.Handlers.Workspace.ListToolboxes)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/toolboxes", s.Handlers.Workspace.CreateToolboxHandler)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/toolboxes/{toolboxID}", s.Handlers.Workspace.GetToolboxByID)
	mux.HandleFunc("PUT /api/workspaces/{workspaceID}/toolboxes/{toolboxID}", s.Handlers.Workspace.UpdateToolboxHandler)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/toolboxes/{toolboxID}", s.Handlers.Workspace.UpdateToolboxHandler)
	mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/toolboxes/{toolboxID}", s.Handlers.Workspace.DeleteToolboxHandler)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/toolboxes/{toolboxID}/versions", s.Handlers.Workspace.CreateToolboxVersionHandler)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/toolboxes/{toolboxID}/status", s.Handlers.Workspace.SetToolboxStatusHandler)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/toolboxes/{toolboxID}/compare", s.Handlers.Workspace.CompareToolboxVersionsHandler)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/toolbox-workshop", s.Handlers.Workspace.GetToolboxWorkshop)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/agent-toolboxes", s.Handlers.Workspace.ListAgentToolboxes)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/agent-toolboxes/{agentInstanceID}", s.Handlers.Workspace.GetAgentToolbox)
	// Preview is a GET that cannot write; use is a POST that revalidates
	// everything the preview claimed (PRD FR-74, FR-83). Keeping them separate
	// is what stops "show me what would happen" from being the same request as
	// "do it".
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/agent-toolboxes/{agentInstanceID}/preview", s.Handlers.Workspace.PreviewToolboxHandler)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/agent-toolboxes/{agentInstanceID}/use", s.Handlers.Workspace.UseToolboxHandler)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/agent-toolboxes/{agentInstanceID}/undo", s.Handlers.Workspace.PreviewUndoToolboxHandler)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/agent-toolboxes/{agentInstanceID}/undo", s.Handlers.Workspace.UndoToolboxHandler)

	// Agent skill access routes
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/agent-skill-access", s.Handlers.Workspace.ListAgentSkillAccess)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/agent-skill-access/{agentInstanceID}", s.Handlers.Workspace.GetAgentSkillAccessEntry)
	mux.HandleFunc("PUT /api/workspaces/{workspaceID}/agent-skill-access/{agentInstanceID}", s.Handlers.Workspace.UpdateAgentSkillAccess)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/agent-skill-access/{agentInstanceID}", s.Handlers.Workspace.UpdateAgentSkillAccess)
	mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/agent-skill-access/{agentInstanceID}", s.Handlers.Workspace.DeleteAgentSkillAccess)

	// Mission routes — workspace-level persistent goal carried out by the
	// Workspace Manager on cadence. See internal/workspace/http_handlers_mission.go.
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/mission", s.Handlers.Workspace.GetMission)
	mux.HandleFunc("PUT /api/workspaces/{workspaceID}/mission", s.Handlers.Workspace.UpdateMission)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/mission", s.Handlers.Workspace.UpdateMission)
	// Goal Prepare: propose/accept a brief, see explained recommendations, pin
	// a toolbox version, and check the same preflight the scheduler runs
	// (PRD FR-92–FR-106). Read paths change nothing; only the two PUTs write.
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/goal/brief", s.Handlers.Workspace.GetGoalBrief)
	mux.HandleFunc("PUT /api/workspaces/{workspaceID}/goal/brief", s.Handlers.Workspace.UpdateGoalBrief)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/goal/brief", s.Handlers.Workspace.UpdateGoalBrief)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/goal/recommendations", s.Handlers.Workspace.GetGoalRecommendations)
	mux.HandleFunc("PUT /api/workspaces/{workspaceID}/goal/toolbox-policy", s.Handlers.Workspace.UpdateGoalToolboxPolicy)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/goal/toolbox-policy", s.Handlers.Workspace.UpdateGoalToolboxPolicy)
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/goal/preflight", s.Handlers.Workspace.GetGoalPreflight)

	mux.HandleFunc("POST /api/workspaces/{workspaceID}/mission/trigger", s.Handlers.Workspace.TriggerMission)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/mission/baseline", s.Handlers.Workspace.RunBaselineNow)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/mission/first-open", s.Handlers.Workspace.GoalFirstOpen)

	// Native-MCP CLI tooling opt-in (workspace + per-agent). Gates whether a
	// CLI-provider agent may run workspace MCP/built-in tools natively. See
	// internal/workspace/http_handlers_native_mcp.go.
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/native-mcp", s.Handlers.Workspace.GetNativeMCPSettings)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/native-mcp", s.Handlers.Workspace.UpdateNativeMCPWorkspace)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/agents/{name}/native-mcp", s.Handlers.Workspace.UpdateNativeMCPAgent)

	// Per-instance refinement of a shared agent definition (role / description /
	// custom_instructions) scoped to this workspace only; never mutates the
	// global definition (PRD FR18). Handled by the session handler which owns
	// the workspace AgentInstances.
	if s.Handlers.Session != nil {
		mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/agents/{name}/instance-settings", s.Handlers.Session.UpdateWorkspaceAgentInstanceSettings)
		// Resolved effective prompt inspector (base + per-workspace refinement).
		mux.HandleFunc("GET /api/workspaces/{workspaceID}/agents/{name}/effective-prompt", s.Handlers.Session.GetWorkspaceAgentEffectivePrompt)
	}

	// Editable base system prompt for a workspace-local agent, stored in the
	// workspace config.json (the source of truth for these agents). Handled by
	// the workspace handler which owns config.json access.
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/agents/{name}/system-prompt", s.Handlers.Workspace.GetWorkspaceAgentSystemPrompt)
	mux.HandleFunc("PATCH /api/workspaces/{workspaceID}/agents/{name}/system-prompt", s.Handlers.Workspace.UpdateWorkspaceAgentSystemPrompt)
}

// registerActionCenterRoutes registers cross-workspace Action Center triage endpoints.
func registerActionCenterRoutes(mux *http.ServeMux, s *Server) {
	// Action Center — cross-workspace triage of mission opportunities.
	if s.Handlers.ActionCenter != nil {
		mux.HandleFunc("GET /api/action-center/opportunities", s.Handlers.ActionCenter.List)
		mux.HandleFunc("GET /api/action-center/library", s.Handlers.ActionCenter.ListLibrary)
		mux.HandleFunc("GET /api/action-center/opportunities/{workspaceID}/{opportunityID}", s.Handlers.ActionCenter.Get)
		mux.HandleFunc("POST /api/action-center/opportunities/{workspaceID}/{opportunityID}/dismiss", s.Handlers.ActionCenter.Dismiss)
		mux.HandleFunc("POST /api/action-center/opportunities/{workspaceID}/{opportunityID}/snooze", s.Handlers.ActionCenter.Snooze)
		mux.HandleFunc("POST /api/action-center/opportunities/{workspaceID}/{opportunityID}/resolve", s.Handlers.ActionCenter.Resolve)
		mux.HandleFunc("POST /api/action-center/opportunities/{workspaceID}/{opportunityID}/add-to-backlog", s.Handlers.ActionCenter.AddToBacklog)
	}
}

func (s *Server) handleWorkspaceCollectionAPI(w http.ResponseWriter, r *http.Request) {
	s.Handlers.Session.HandleWorkspaces(w, r)
}

func (s *Server) handleWorkspaceAPI(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path

	// Check if this is a workspace notes request: /api/workspaces/{id}/notes[/...].
	// Match only when "notes" is the second path segment so that linked-directory
	// file paths with a "notes/" subfolder (e.g. /directories/{id}/files/notes/foo.md)
	// don't get misrouted to the notes handler and rejected as "Invalid path".
	trimmed := strings.TrimPrefix(path, "/api/workspaces/")
	parts := strings.Split(trimmed, "/")
	// Stale feature subpaths must never fall through to workspace CRUD.
	if len(parts) >= 2 && (parts[1] == "file-janitor" || parts[1] == "downloads-janitor") {
		http.NotFound(w, r)
		return
	}
	if len(parts) >= 2 && parts[1] == "notes" {
		s.Handlers.Session.HandleWorkspaceNotes(w, r)
		return
	}
	// Runtime subresources (attachments, tasks, files, folders,
	// directories, agents, project-open, events, output-dir, ...) are served by
	// explicit Go 1.22 ServeMux patterns registered via workspace.RegisterRoutes.
	// Everything else (workspace CRUD, agent add/remove, layout) is served by the
	// session workspace handler.
	s.Handlers.Session.HandleWorkspaces(w, r)
}
