// Package server provides HTTP handler initialization methods for the ServerBuilder.
// This file contains the method for initializing all HTTP handlers.
package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	agenthttp "github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/agentmap"
	"github.com/johnjallday/ori-agent/internal/agentmaphttp"
	"github.com/johnjallday/ori-agent/internal/backuprecovery"
	"github.com/johnjallday/ori-agent/internal/blueprintintake"
	"github.com/johnjallday/ori-agent/internal/blueprintintakehttp"
	"github.com/johnjallday/ori-agent/internal/blueprintintakewizard"
	"github.com/johnjallday/ori-agent/internal/calendarhttp"
	"github.com/johnjallday/ori-agent/internal/characterhttp"
	"github.com/johnjallday/ori-agent/internal/chathttp"
	"github.com/johnjallday/ori-agent/internal/cliagent"
	"github.com/johnjallday/ori-agent/internal/cliagenthttp"
	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/connections"
	"github.com/johnjallday/ori-agent/internal/connectionshttp"
	"github.com/johnjallday/ori-agent/internal/devicehttp"
	"github.com/johnjallday/ori-agent/internal/evolution"
	"github.com/johnjallday/ori-agent/internal/evolutionhttp"
	"github.com/johnjallday/ori-agent/internal/externalagents"
	"github.com/johnjallday/ori-agent/internal/externalagentshttp"
	"github.com/johnjallday/ori-agent/internal/featureflags"
	"github.com/johnjallday/ori-agent/internal/filejanitor"
	"github.com/johnjallday/ori-agent/internal/filejanitorhttp"
	"github.com/johnjallday/ori-agent/internal/fileshttp"
	"github.com/johnjallday/ori-agent/internal/filewatcher"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/followup"
	"github.com/johnjallday/ori-agent/internal/githubhttp"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/locationhttp"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/macwake"
	"github.com/johnjallday/ori-agent/internal/mailbox"
	"github.com/johnjallday/ori-agent/internal/mailboxvault"
	"github.com/johnjallday/ori-agent/internal/mcp"
	"github.com/johnjallday/ori-agent/internal/mcphttp"
	"github.com/johnjallday/ori-agent/internal/meetingprep"
	"github.com/johnjallday/ori-agent/internal/modelcategoryhttp"
	"github.com/johnjallday/ori-agent/internal/notehttp"
	"github.com/johnjallday/ori-agent/internal/onboardinghttp"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/personalhqhttp"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/pluginhttp"
	"github.com/johnjallday/ori-agent/internal/pluginworkspace"
	"github.com/johnjallday/ori-agent/internal/progression"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/review"
	"github.com/johnjallday/ori-agent/internal/reviewhttp"
	"github.com/johnjallday/ori-agent/internal/runtimecapability"
	"github.com/johnjallday/ori-agent/internal/runtimecapabilityhttp"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/sessionfiles"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/settingshttp"
	"github.com/johnjallday/ori-agent/internal/settingsreset"
	"github.com/johnjallday/ori-agent/internal/setupwizard"
	"github.com/johnjallday/ori-agent/internal/setupwizardhttp"
	"github.com/johnjallday/ori-agent/internal/skills"
	"github.com/johnjallday/ori-agent/internal/skillshttp"
	"github.com/johnjallday/ori-agent/internal/speechhttp"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/usagehttp"
	"github.com/johnjallday/ori-agent/internal/usagelimits"
	"github.com/johnjallday/ori-agent/internal/userhttp"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/vault"
	"github.com/johnjallday/ori-agent/internal/vaulthttp"
	"github.com/johnjallday/ori-agent/internal/wakecoord"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacecapability"
	"github.com/johnjallday/ori-agent/internal/workspacecapabilityhttp"
	"github.com/johnjallday/ori-agent/internal/workspacemap"
	"github.com/johnjallday/ori-agent/internal/workspacemaphttp"
	"github.com/johnjallday/ori-agent/internal/workspaceplan"
	"github.com/johnjallday/ori-agent/internal/workspacerun"
)

// initializeHandlers creates all HTTP handlers and wires up dependencies.
func (b *ServerBuilder) initializeHandlers() {
	b.locationHandler = locationhttp.NewHandler(b.locationManager)
	b.usageHandler = usagehttp.NewHandler(b.costTracker)
	b.usageHandler.SetLimitsService(usagelimits.NewService())
	b.usageHandler.SetMirrorInstaller(usagelimits.NewMirrorInstaller(b.configManager))
	b.mcpHandler = mcphttp.NewHandler(b.mcpRegistry, b.mcpConfigManager)
	b.mcpHandler.SetAdmissionGate(b.resetWork)
	b.macWakeService = macwake.NewService(b.configManager)
	// Ori owns one system wake event and this service is the only thing that
	// programs it. The shared coordinator is how other Ori processes —
	// including Herdr Overnight Runs and wake-enabled continuations — ask for
	// one without ever calling pmset themselves.
	if dir, err := wakecoord.DefaultDir(); err == nil {
		b.resetWakeStore = wakecoord.New(dir)
		b.macWakeService.UseCoordinator(b.resetWakeStore)
	}
	b.settingsHandler = settingshttp.NewHandler(b.st, b.configManager, b.clientFactory, b.llmFactory)
	b.settingsHandler.SetMacWakeService(b.macWakeService)
	b.speechHandler = speechhttp.NewHandler(b.configManager)

	b.chatHandler = chathttp.NewHandler(b.st, b.clientFactory)
	b.chatHandler.SetAdmissionGate(b.resetWork)
	b.chatHandler.SetLLMFactory(b.llmFactory)
	b.chatHandler.SetCostTracker(b.costTracker)
	b.chatHandler.SetMCPRegistry(b.mcpRegistry)
	b.chatHandler.SetMCPConfigManager(b.mcpConfigManager)
	b.chatHandler.SetWorkspaceStore(b.workspaceStore) // Will be set later

	applyUtilitySettings := func() {
		cfg := b.configManager.Get()
		b.utilityToolRegistry = buildUtilityToolRegistry(cfg.Utility)
		b.chatHandler.SetUtilityToolRegistry(b.utilityToolRegistry)
		if b.taskHandler != nil {
			b.taskHandler.SetUtilityToolProvider(b.utilityToolRegistry)
		}
		if b.orchestrationTaskHandler != nil {
			b.orchestrationTaskHandler.SetUtilityToolProvider(b.utilityToolRegistry)
		}
		b.chatHandler.SetBrowserMCPPreference(cfg.Utility.BrowserControlProvider)
		b.syncPlaywrightBrowserSettings(cfg.Utility)
	}
	applyUtilitySettings()
	b.settingsHandler.SetUtilitySettingsReloader(applyUtilitySettings)

	b.usageHandler.SetUtilityTelemetry(b.chatHandler.UtilityTelemetry())
	if featureflags.EvolutionEnabled() {
		b.evolutionService = evolution.NewService(b.st, b.onboardingMgr, nil)
		b.evolutionService.SetActivityLogger(b.activityLogger)
		b.chatHandler.SetEvolutionService(b.evolutionService)
		logger.Info("Evolution feature enabled", logger.Fields{})
	} else {
		b.evolutionService = nil
		b.chatHandler.SetEvolutionService(nil)
		logger.Info("Evolution feature disabled via ORI_EVOLUTION_ENABLED", logger.Fields{})
	}
	b.chatHandler.SetShutdownFunc(func() {
		logger.Info("Shutting down ori-agent server", logger.Fields{})
		b.server.Shutdown()
		logger.Info("Server shut down complete, exiting", logger.Fields{})
		os.Exit(0)
	})

	if b.evolutionService != nil {
		b.evolutionHandler = evolutionhttp.NewHandler(b.st, b.onboardingMgr, b.evolutionService)
	} else {
		b.evolutionHandler = nil
	}
	b.onboardingHandler = onboardinghttp.NewHandler(b.onboardingMgr)
	b.deviceHandler = devicehttp.NewHandler(b.onboardingMgr)
	b.resetHandler = settingshttp.NewResetHandler(b.onboardingMgr, b.st, config.DefaultDataDir())
	b.resetPlanner = settingsreset.NewPlanner(b.resetPreviewOwners)
	b.resetHandler.SetPreviewPlanner(b.resetPlanner)

	// Initialize auto-config handler for agent creation
	b.autoConfigHandler = agenthttp.NewAutoConfigHandler(b.llmFactory, b.configManager)

	// Initialize smart onboarding handler
	systemProvider, systemModel := b.configManager.GetSystemModel()
	b.smartOnboardingHandler = onboardinghttp.NewSmartOnboardingHandler(b.st, b.llmFactory, b.onboardingMgr, systemProvider, systemModel)

	// Initialize model category store and handler
	modelCategoryStore, err := store.NewFileModelCategoryStore("model_categories.json")
	if err != nil {
		logger.Error("Failed to create model category store", logger.Fields{"error": err})
		// Non-fatal: continue without model categories
	} else {
		b.modelCategoryStore = modelCategoryStore
		b.modelCategoryHandler = modelcategoryhttp.NewHandler(modelCategoryStore)
		b.autoCategorizeHandler = modelcategoryhttp.NewAutoCategorizeHandler(modelCategoryStore, b.llmFactory, b.configManager)
	}

	// Initialize session store and handler
	ctx := context.Background()
	sessionStore, err := session.NewHybridStore(ctx, session.DefaultHybridStoreConfig())
	if err != nil {
		logger.Error("Failed to create session store", logger.Fields{"error": err})
		// Non-fatal: continue without session management
	} else {
		session.SetAdmissionGate(sessionStore, b.resetWork)
		b.sessionStore = sessionStore
		b.userProvider = userprofile.LocalUserProvider{}
		userProfileStore := userprofile.NewSQLiteStore(sessionStore.DB())
		b.userStore = userProfileStore
		b.onboardingMgr.SetUserStore(b.userStore)
		b.seedLocalUserProfile(ctx)
		b.userHandler = userhttp.NewHandler(b.userStore, b.userProvider)
		b.chatHandler.SetUserProfileDeps(b.userStore, b.userProvider)
		b.sessionHandler = sessionhttp.New(sessionStore)
		b.sessionHandler.SetWorkspaceRootResolver(func() string {
			return resolveWorkspaceRoot(b.configManager)
		})
		b.sessionHandler.SetTemplatesRootResolver(func() string {
			return resolveTemplatesRoot(b.configManager)
		})
		b.sessionHandler.SetAgentStore(b.st)
		// A manager parked with its trashed workspace takes its Agent Map
		// position and activity log with it, so a new agent with the same name
		// starts without them. Both are read when used: the map store is wired
		// in a later phase.
		b.sessionHandler.SetAgentNameFollowers(
			func(ctx context.Context, from, to string) error {
				if b.agentMapStore == nil {
					return nil
				}
				return b.agentMapStore.RenamePosition(ctx, from, to)
			},
			func(_ context.Context, from, to string) error {
				if b.activityLogger == nil {
					return nil
				}
				return b.activityLogger.RenameAgentLogs(from, to)
			},
		)
		// "Turn into a note" asks the conversation's agent, on its own model, to
		// organize the reply; resolved per press.
		b.sessionHandler.SetReplyNoteModel(b.replyNoteModel)
		// Turning a Home's song details off also drops what the folder's agent wrote
		// from them. The folder agent is looked up when the switch is used, so it
		// does not matter which of the two is wired first.
		b.sessionHandler.SetSongDetailsOffHook(func(homeID string) {
			// A read in progress stops; nothing from its batch in flight is kept.
			b.sessionHandler.FillRunner().Stop(homeID)
			if b.folderAgentService != nil {
				b.folderAgentService.ForgetLearned(homeID)
			}
		})
		// A Home's lead asks once whether to learn the songs; a folder fed into
		// the Home that holds or answered its own offer is that one question
		// (lead-asks-to-learn). Looked up when the summary is read.
		b.sessionHandler.SetFolderSongsAskedHook(func(ctx context.Context, homeID string) bool {
			return b.folderAgentService != nil && b.folderAgentService.HomeSongsAsked(ctx, homeID)
		})
		if b.configManager != nil {
			b.sessionHandler.SetSystemModelReader(b.configManager)
			// A role's Create dialog that asked for a model because Ori had
			// none saves the chosen one as the default (hire-asks-for-model).
			b.sessionHandler.SetHireDefaultModel(b.hireDefaultModelForRoles)
		}
		// Personal HQ needs the concrete SQLite store (not the narrower
		// userprofile.UserStore interface) for its focused designation/
		// onboarding-state methods; see internal/personalhq.ProfileStore.
		// The setup coordinator reuses b.sessionHandler's exact production
		// workspace-creation path (internal/personalhq.WorkspaceCreator) so
		// Build My HQ never duplicates that logic.
		b.personalHQService = personalhq.NewService(userProfileStore, sessionStore)
		personalHQSetup := personalhq.NewSetupCoordinator(b.personalHQService, b.sessionHandler, sessionStore)
		// The upgrade coordinator reuses b.sessionHandler as the specialist
		// provisioner (EnsureSpecialists), so Build My HQ and Upgrade converge on
		// one provisioning path (task 2.9).
		personalHQUpgrade := personalhq.NewUpgradeCoordinator(b.personalHQService, sessionStore, b.sessionHandler)
		b.personalHQHandler = personalhqhttp.NewHandler(b.personalHQService, personalHQSetup, personalHQUpgrade, b.userProvider)
		// Workspace import needs the authoritative service too: an exported
		// workspace.json can carry a personal_hq marker, and the folder-side
		// projection alone is not a designation (Issue #290). Only Designate
		// is exposed, so an import never replaces an existing HQ.
		b.sessionHandler.SetPersonalHQDesignator(b.personalHQService)
		b.sessionHandler.SetPersonalHQTrashLookup(func(ctx context.Context) (*personalhq.Status, error) {
			userID, err := b.userProvider.CurrentUserID(ctx)
			if err != nil {
				return nil, err
			}
			return b.personalHQService.Status(ctx, userID)
		})
		// The workspace stores are constructed in a later phase. Passing the
		// method value keeps Watchtower reads live once those stores are ready.
		b.personalHQHandler.SetWatchtowerSources(b.watchtowerSnapshotSources)
		// Email Ops resolution needs template provenance, a folder-store field
		// the SQLite-primary store drops — so it reads through the FileStore.
		// Lazy: the FileStore is constructed in a later phase (Phase 18).
		b.personalHQHandler.SetEmailOpsSource(func() workspace.EmailOpsWorkspaceSource {
			if b.workspaceFileStore == nil {
				return nil
			}
			return b.workspaceFileStore
		})
		// Structured follow-ups (Group 6): a dedicated SQLite domain over the
		// shared database.
		b.followUpService = followup.NewService(followup.NewSQLiteStore(sessionStore.DB()))
		// Calendar Ops meeting-prep event-to-note links (Group 6): a dedicated
		// SQLite domain over the shared database, same pattern as follow-ups.
		b.meetingPrepStore = meetingprep.NewSQLiteStore(sessionStore.DB())
		b.personalHQHandler.SetFollowUps(b.followUpService)
		b.personalHQHandler.SetFollowUpTickets(b.followUpService, b.ticketServiceForBridges)
		// A note follow-up names the connected notes folder. Lazy: the
		// second-brain service is built in a later phase.
		b.personalHQHandler.SetNoteSources(func() personalhqhttp.NoteSourceReader {
			if b.personalAssistantSecondBrain == nil {
				return nil
			}
			return b.personalAssistantSecondBrain
		})
		// End-of-day journal (Group 7): grounded on the day's closed follow-ups,
		// saved as a dated Personal HQ note (never MEMORY.md by default).
		journal := personalhq.NewJournalService(
			b.personalHQService,
			&journalSnapshotBuilder{followups: b.followUpService},
			sessionStore,
		)
		// A saved journal is also copied to that day's note in a second brain
		// Ori set up; the service is read when a journal is saved.
		journal.SetDailyMirror(journalDailyMirror{builder: b})
		b.personalHQHandler.SetJournal(journal)
		// Initialize auto-classify handler for session classification
		b.autoClassifyHandler = sessionhttp.NewAutoClassifyHandler(sessionStore, b.st, b.llmFactory, b.configManager)
		// Initialize smart input handler for Workspace Hub classification
		b.smartInputHandler = sessionhttp.NewSmartInputHandler(sessionStore, b.llmFactory, b.configManager)
		// Initialize note generation handler
		b.noteHandler = notehttp.NewHandler(b.llmFactory, b.configManager, b.st)
		// Wire session store to chat handler for multi-tab support
		b.chatHandler.SetSessionStore(sessionStore)
		// Wire tool call store for conversation review
		b.chatHandler.SetToolCallStore(sessionStore.ToolCallStore())
	}

	// Initialize session files store and handler
	sessionFilesPath := filepath.Join(".", "session_files")
	sessionFilesStore, err := sessionfiles.NewStore(sessionFilesPath)
	if err != nil {
		logger.Error("Failed to create session files store", logger.Fields{"error": err})
		// Non-fatal: continue without session files management
	} else {
		b.sessionFilesStore = sessionFilesStore

		// Create file watcher
		watcher, err := filewatcher.NewWatcher(filewatcher.DefaultWatcherConfig())
		if err != nil {
			logger.Error("Failed to create file watcher", logger.Fields{"error": err})
		} else {
			b.sessionFilesWatcher = watcher
			watcher.Start()
		}

		// Create files HTTP handler
		b.sessionFilesHandler = fileshttp.NewHandler(sessionFilesStore, b.sessionFilesWatcher)
		b.sessionFilesHandler.SetDesktopOpener(b.desktopOpener)
		logger.Info("Session files management initialized", logger.Fields{"path": sessionFilesPath})
	}

	// Initialize review system
	if b.sessionStore != nil {
		reviewStore := review.NewSQLiteStore(b.sessionStore.DB())
		reviewRunner := review.NewRunner(
			reviewStore,
			b.sessionStore,
			b.sessionStore.ToolCallStore(),
			review.DefaultDetectionConfig(),
		)
		reviewRunner.SetAdmissionGate(b.resetWork)
		// Wire up agent store for per-agent review settings
		if b.st != nil {
			reviewRunner.SetAgentStore(b.st)
		}
		b.reviewHandler = reviewhttp.NewHandler(reviewRunner, reviewStore)
		logger.Info("Review system initialized", logger.Fields{})

		vaultStore := vault.NewStore(b.sessionStore.DB(), vault.StoreOptions{
			ManagedVaultRoot: resolveVaultRoot(b.configManager),
		})
		b.vaultHandler = vaulthttp.NewHandler(vaultStore)
		// Wire remote MCP OAuth credential persistence now that the vault
		// store exists; the MCP registry/handler were constructed earlier
		// (initializeMCP) without it, matching the lazy-store pattern used
		// for workspaceStore elsewhere in this file.
		mcp.ConfigureRemoteOAuth(newVaultMCPCredentialStore(vaultStore), mcpOAuthUserID)
		if b.mcpHandler != nil {
			b.mcpHandler.SetVaultOAuthStore(vaultStore)
		}
		// The legacy in-app Personal HQ email OAuth settings are gone: Google
		// Account is now the only supported Gmail connection path, configured with
		// ORI_GOOGLE_CONNECTION_CLIENT_ID/_SECRET (FR 61, 62). Nothing overrides
		// the vault's per-provider OAuth client any more.
		b.settingsHandler.SetVaultRootUpdater(vaultStore.SetManagedVaultRoot)
		if b.workspaceHandler != nil {
			b.workspaceHandler.SetEmailAccountStore(vaultStore)
		}
		// The mailbox read/link/send runtime depends on b.workspaceStore, which is
		// still nil at this phase (Phase 17). Stash the vault store and defer that
		// wiring to wireMailboxRuntime, called after the workspace store exists
		// (Phase 18).
		b.vaultStore = vaultStore
		b.wireEmailSetup(vaultStore)
		logger.Info("Vault system initialized", logger.Fields{})
	}

	// Google Account connection (identity connect flow). Identity-only in this
	// group — product grants arrive later. The verifier is lazy so startup does
	// no network call; client credentials come from env in dev and are baked in
	// for official builds.
	{
		// Precedence: operator env vars → official-build embedded client → none.
		clientID, clientSecret, clientSource, clientVerdict := connections.ResolveOAuthClientChecked()
		// A self-hosted operator who pasted the wrong value (classically their own
		// Google address) learns at startup rather than mid-browser-flow (FR 63-65).
		// The verdict carries no secret, and the secret is never logged.
		if clientSource.Configured() && !clientVerdict.OK() {
			logger.Warn("Google connection OAuth client is not usable", logger.Fields{
				"problem":  string(clientVerdict.Problem),
				"guidance": clientVerdict.Message(),
			})
		}
		connStore := connections.NewStore(config.DefaultDataDir())
		b.connStore = connStore
		connFlow := connections.NewIdentityFlow(
			connections.OAuthConfig{ClientID: clientID, ClientSecret: clientSecret, Verdict: clientVerdict},
			connections.NewStateStore(10*time.Minute),
			connStore,
			connections.NewLazyGoogleVerifier(clientID),
		)
		// Enabling Gmail stores its OAuth credential as a vault EmailAccount, so
		// the native mailbox reuses it (FR 39); the same adapter also links the
		// grant to workspaces without re-auth (FR 47, 54). Requires the vault
		// store (Phase 17).
		consentLog := connections.NewConsentLog(config.DefaultDataDir())
		b.consentLog = consentLog
		connDeps := connectionshttp.Deps{
			Flow:           connFlow,
			Store:          connStore,
			Guard:          connectionshttp.NewOriginGuard(),
			Impacts:        connectionImpactEnumerator{b: b},
			Teardown:       connectionProductTeardown{b: b},
			Health:         connectionGrantHealth{b: b},
			HealthNotifier: connectionHealthNotifier{b: b},
			Consent:        consentLog,
		}
		if b.vaultStore != nil {
			sink := newGmailCredentialSink(b.vaultStore)
			b.gmailSink = sink
			connFlow.WithCredentialSink(sink)
			// Resolve + verify the destination vault BEFORE opening Google, and
			// re-verify it at callback time, so a locked or missing vault becomes an
			// explicit unlock/choose prompt instead of a failure after authorization
			// (FR 1, 3-9, 12-14).
			catalog := newConnectionVaultCatalog(b.vaultStore)
			connFlow.WithVaultCatalog(catalog)
			connDeps.Vaults = catalog
			connDeps.Linker = sink
			connDeps.Migrator = sink
		}
		b.connectionsHandler = connectionshttp.NewHandler(connDeps)
		// The GitHub connection is a separate, simpler surface: one static
		// token rather than an OAuth grant, so it shares only the origin
		// guard. Its token lives in the same vault-backed MCP credential
		// store every remote MCP server uses.
		githubConn := githubhttp.NewConnection(nil)
		b.githubHandler = githubhttp.NewHandler(githubConn, connectionshttp.NewOriginGuard())
		// The repository binding is resolved lazily: this runs in phase 17,
		// and b.workspaceStore is not assigned until phase 18. Reading it
		// here would capture nil, the resolver would answer "no binding"
		// forever, and the proposal routes would never register -- a write
		// path that is silently absent rather than visibly broken.
		b.githubHandler.WithBroker(githubhttp.NewBroker(
			githubhttp.NewRepoResolver(b.githubWorkspaceStore),
			githubhttp.NewExecutor(githubConn),
		))
		// Lets Settings report which workspaces depend on the connection,
		// so a disconnect can say what it will break. Same lazy resolution:
		// the workspace store does not exist yet at this phase.
		b.githubHandler.WithWorkspaces(
			lazyGitHubWorkspaceStore{b: b},
			githubWorkspaceLister{b: b},
		)
		// When a Google MCP server (Calendar/Drive) authorizes, verify the ID
		// token and attach the grant to this connection (FR 23, 40).
		mcp.SetGoogleMCPIdentityHook(b.googleMCPIdentityHook)
		mcp.SetGoogleMCPLoginHint(b.googleConnectionEmail)
		// Cap Google Drive to its fail-closed read-only tool allowlist, enforced
		// server-side at both listing and execution (FR 66, 67). Independent of
		// whether a Google account is connected — a manually added Drive MCP
		// server is capped too.
		mcp.SetToolExposureHook(b.mcpToolExposureAllowed)
		// Fence + bound untrusted Google Drive result content before it reaches
		// the LLM (FR 71, 73).
		mcp.SetToolResultTextHook(b.sanitizeDriveResultText)
		logger.Info("Google connection handler initialized", logger.Fields{"configured": clientSource.Configured(), "client_source": string(clientSource)})
	}

	// Initialize external agents (Claude Code, Codex)
	claudeReader := externalagents.NewClaudeReader("")
	codexReader := externalagents.NewCodexReader("")
	b.externalAgentsCache = externalagents.NewCache(claudeReader, codexReader)
	if err := b.externalAgentsCache.Load(); err != nil {
		logger.Warn("Failed to load external agents cache", logger.Fields{"error": err})
		// Non-fatal: continue without external agents
	}
	// claudeCLIDetected is evaluated lazily so it reflects the CLI registry,
	// which is created just below (after this handler). By request time the
	// registry has run AutoDetect.
	claudeCLIDetected := func() bool {
		return b.cliAgentRegistry != nil && b.cliAgentRegistry.IsAvailable(cliagent.BackendClaude)
	}
	codexCLIDetected := func() bool {
		return b.cliAgentRegistry != nil && b.cliAgentRegistry.IsAvailable(cliagent.BackendCodex)
	}
	b.externalAgentsHandler = externalagentshttp.New(b.externalAgentsCache, b.configManager, claudeCLIDetected, codexCLIDetected)
	logger.Info("External agents support initialized", logger.Fields{})

	// Initialize CLI agent adapter (delegatable CLI agents)
	b.cliAgentRegistry = cliagent.NewRegistry()
	b.cliAgentRegistry.AutoDetect()
	b.cliAgentLogger = cliagent.NewEventLogger(filepath.Dir(b.agentStorePath))

	// Create step planner using system model if available
	var cliPlanner *cliagent.StepPlanner
	if b.llmFactory != nil && b.configManager != nil {
		sysProvider, sysModel := b.configManager.GetSystemModel()
		if sysProvider != "" && sysModel != "" {
			if p, err := b.llmFactory.GetProvider(sysProvider); err == nil {
				cliPlanner = cliagent.NewStepPlanner(p, sysModel)
			}
		}
	}
	if cliPlanner == nil && b.llmFactory != nil {
		// Fallback: try any available provider
		for _, info := range b.llmFactory.ListProviders() {
			if p, err := b.llmFactory.GetProvider(info.Name); err == nil {
				models := p.DefaultModels()
				model := ""
				if len(models) > 0 {
					model = models[0]
				}
				cliPlanner = cliagent.NewStepPlanner(p, model)
				break
			}
		}
	}

	b.cliAgentExecutor = cliagent.NewMicroStepExecutor(
		b.cliAgentRegistry,
		cliPlanner,
		b.cliAgentLogger,
		cliagent.NewDiffDetector(),
		b.costTracker,
	)
	b.cliAgentExecutor.SetAdmissionGate(b.resetWork)
	b.cliAgentHandler = cliagenthttp.NewHandler(b.cliAgentExecutor, b.cliAgentRegistry, b.cliAgentLogger)
	b.cliAgentHandler.SetAdmissionGate(b.resetWork)
	logger.Info("CLI agent adapter initialized", logger.Fields{
		"backends": len(b.cliAgentRegistry.List()),
	})

	if b.sessionStore != nil {
		b.workspaceRunStore = workspacerun.NewSQLiteStore(b.sessionStore.DB())
	} else {
		b.workspaceRunStore = workspacerun.NewMemoryStore()
	}

	runProfiles := workspacerun.NewProfileRegistry()
	b.workspaceRunExecutors = workspacerun.NewExecutorRegistry()
	nativeCLIExecutor := workspacerun.NewNativeCLIExecutor(b.cliAgentRegistry)
	if b.workspaceFileStore != nil {
		// Inject workspace memory into native-CLI run prompts (read-only context).
		nativeCLIExecutor.SetWorkspaceFolderResolver(b.workspaceFileStore)
	}
	b.workspaceRunExecutors.Register(workspacerun.ExecutorKindNativeCLI, nativeCLIExecutor)
	b.workspaceRunExecutors.Register(workspacerun.ExecutorKindOriAgent, workspacerun.NewOriAgentExecutor())
	runEnv := workspacerun.NewLocalEnvironmentManager("")
	runValidator := workspacerun.NewValidator()
	resolveRunRoots := func(workspaceID string) []string {
		root := resolveWorkspaceRoot(b.configManager)
		if strings.TrimSpace(root) == "" {
			return nil
		}
		return []string{root}
	}
	b.workspaceRunService = workspacerun.NewService(b.workspaceRunStore, runProfiles, b.workspaceRunExecutors, runEnv, runValidator, resolveRunRoots)
	b.workspaceRunService.SetAdmissionGate(b.resetWork)
	if b.workspaceStore != nil {
		b.workspaceRunService.SetTaskReferenceURLResolver(func(_ context.Context, workspaceID, taskID string) (string, error) {
			ws, err := b.workspaceStore.Get(workspaceID)
			if err != nil || ws == nil {
				return "", err
			}
			for _, task := range ws.Tasks {
				if task.ID == taskID {
					return task.ReferenceURL, nil
				}
			}
			return "", nil
		})
	}
	b.workspaceRunHandler = workspacerun.NewHandler(b.workspaceRunStore, b.workspaceRunService)
	b.workspaceRunHandler.SetAdmissionGate(b.resetWork)
	b.registerWorkspaceRunTaskValidationMirror()
	logger.Info("Workspace Runs initialized", logger.Fields{
		"durable": b.sessionStore != nil,
	})

	// Workspace Planning Workflow. Plans are durable when a database is
	// available and in-memory otherwise, matching how Runs degrade: the API
	// stays usable in a database-less build rather than disappearing.
	if b.sessionStore != nil {
		b.workspacePlanStore = workspaceplan.NewSQLiteStore(b.sessionStore.DB())
	} else {
		b.workspacePlanStore = workspaceplan.NewMemoryStore()
	}
	b.workspacePlanService = workspaceplan.NewService(b.workspacePlanStore)
	b.workspacePlanService.SetAdmissionGate(b.resetWork)
	// The planner resolves its provider per call, so changing the configured
	// model takes effect without a restart. A resolver that cannot produce a
	// structured-output provider disables generation only: editing, review,
	// and approval keep working (FR-58, FR-177).
	b.workspacePlanService.SetGenerator(workspaceplan.NewGenerator(
		workspaceplan.NewLLMPlanModel(b.resolvePlanningProvider)))
	b.assistantReflectionModel = newLLMAssistantReflectionModel(b.resolvePlanningProvider, b.llmFactory)
	if b.sessionHandler != nil {
		b.sessionHandler.SetAssistantReflectionModel(b.assistantReflectionModel)
		b.sessionHandler.SetJourneyModels(folderAgentHiring{builder: b}.Models)
		b.sessionHandler.SetWelcomePlanner(b.welcomePlanner)
		b.sessionHandler.SetAssistantModelValidator(func(providerName, modelName string) error {
			providerName = strings.ToLower(strings.TrimSpace(providerName))
			if providerName == "" {
				return fmt.Errorf("provider is required")
			}
			provider, err := b.llmFactory.GetProvider(providerName)
			if err != nil {
				return err
			}
			modelName = strings.TrimSpace(modelName)
			if modelName == "" {
				return nil
			}
			for _, available := range provider.DefaultModels() {
				if available == modelName {
					return nil
				}
			}
			return fmt.Errorf("model %q is not available for provider %q", modelName, providerName)
		})
	}
	b.workspacePlanHandler = workspaceplan.NewHandler(b.workspacePlanService)
	b.workspacePlanHandler.SetAvailabilityResolver(b.resolvePlanAvailability)
	// The materializer is NOT built here: b.workspaceStore is still nil at this
	// phase, and capturing it now would leave materialization permanently
	// disabled with no error to show for it. It is wired in
	// attachWorkspacePlanMaterializer once the store exists.
	logger.Info("Workspace Plans initialized", logger.Fields{
		"durable": b.sessionStore != nil,
	})

	// Initialize skills manager and handler (local + external).
	//
	// Installed skills live in <Workspace Directory>/Skills. The folder is
	// resolved on every read, through the same resolver the agent store uses,
	// so switching the Workspace Directory switches the skills with it.
	b.skillsManager = skills.NewManager(skills.ManagerConfig{
		AgentStorePath: b.agentStorePath,
		PersonalSkillsDirResolver: func() string {
			return workspaceSkillsDir(b.configManager)
		},
		ExternalAgents: b.externalAgentsCache,
		ConfigManager:  b.configManager,
	})
	// Enforce stage-based active-skill slot caps (PRD section C). Reads the
	// agent's stage + expert flag through the store on each check, no caching.
	b.skillsManager.SetLoadoutResolver(newLoadoutResolverAdapter(b.st))
	// Per-agent skill state lives in the agent's own folder, which for the
	// user's agents is in the Workspace Directory, not beside agents.json.
	if composite, ok := b.st.(*store.CompositeStore); ok {
		b.skillsManager.SetAgentFolderResolver(composite.AgentFolder)
	}
	b.skillsHandler = skillshttp.New(b.skillsManager, b.st, b.llmFactory, b.configManager)
	b.chatHandler.SetSkillsManager(b.skillsManager)

	// Curated character catalog (read-only). The catalog is embedded and
	// validated at load, so a failure here means the binary shipped a broken
	// manifest. Log it and leave the handler nil rather than refusing to boot:
	// characters are presentation, and every surface falls back to the
	// deterministic avatar identity without them (FR-14/FR-74).
	// Ori Guide. Its workspace store is attached in the workspace phase; nothing
	// it does today needs one.
	b.oriGuideHandler = agenthttp.NewGuideHandler()

	if characterHandler, err := characterhttp.New(); err != nil {
		logger.Error("Character catalog failed to load; portraits will fall back to generated identities", logger.Fields{"error": err})
	} else {
		b.characterHandler = characterHandler
	}

	// Plugin installer (Claude Code- and Codex-compatible bundles): wired over the
	// MCP registry; installed plugins live under <data dir>/plugins, and their
	// skills are read in place from there. Anchored to config.DefaultDataDir() (same root as the
	// connections store and secrets reset above), not a bare "plugins" literal:
	// a relative path resolves against the SERVER PROCESS's working directory,
	// which is project-checkout-dependent when launched from a terminal but
	// defaults to "/" for the menu bar app's LaunchAgent (no WorkingDirectory
	// key) — every install/preview there failed on "create clone dir: permission
	// denied", masked by the frontend into an unhelpful generic 400. Same class
	// of bug as the CWD-relative agent store path fixed in #179.
	if b.mcpConfigManager != nil && b.mcpRegistry != nil {
		pluginsDir := filepath.Join(config.DefaultDataDir(), "plugins")
		b.pluginHandler = pluginhttp.NewHandler(b.mcpConfigManager, b.mcpRegistry, pluginsDir)
		if err := b.pluginHandler.Manager().CleanChatCandidates(); err != nil {
			logger.Warn("Could not clean abandoned chat plugin previews", logger.Fields{"error": err})
		} else if b.chatHandler != nil {
			b.chatHandler.SetChatPlugins(b.pluginHandler.Manager())
		}
		b.pluginHandler.UpdateChecker().SetAdmissionGate(b.resetWork)
		b.homeUpgradeSlot = &homeUpgradeSlot{}
		upgrades := b.homeUpgradeSlot
		b.pluginHandler.Manager().SetReplacementGuard(func(current plugin.InstalledPlugin, nextVersion, nextFingerprint string) error {
			return refuseUnreviewedHomeReplacement(b.workspaceStore, current, nextVersion, nextFingerprint, upgrades.allows)
		})
		b.wirePluginSkills()
		// The Workspace Directory's plugin list (Plugins.json) records every
		// install, update, and uninstall, and is filled from this machine's
		// plugins only for a root this data dir confirmed.
		b.pluginHandler.SetWorkspaceRootResolver(func() string {
			return resolveWorkspaceRoot(b.configManager)
		})
		b.pluginHandler.SetPluginListSkipsPath(filepath.Join(config.DefaultDataDir(), "plugin_list_skips.json"))
		b.pluginHandler.FillWorkspaceList(shouldRunWorkspaceStartupMaintenance(b.configManager))
	}

	// Let workspaces created from a template bind its declared default tools
	// (skills / MCP servers / plugins) at creation, applying only what is present.
	// The applier reads the SyncStore + MCP config lazily at request time.
	if b.sessionHandler != nil {
		if b.pluginHandler != nil {
			b.sessionHandler.SetInstalledPluginLister(b.pluginHandler.Manager())
			if b.chatHandler != nil {
				b.chatHandler.SetProjectLibraryEvidence(b.sessionHandler.AssistantLibraryProviderEvidence)
				b.chatHandler.SetHomeSheet(b.sessionHandler.HomeDeclaresSheet)
				b.chatHandler.SetHomeTagsField(b.sessionHandler.HomeTagsField)
				b.chatHandler.SetHomeFiller(b.homeFiller)
				// Catalog lookups from a linked song or the Studio itself.
				b.chatHandler.SetResourceCatalogs(b.sessionHandler.ResourceCatalogs)
			}
		}
		b.sessionHandler.SetTemplateToolApplier(makeTemplateToolApplier(b))
		b.sessionHandler.SetAgentToolApplier(makeAgentToolApplier(b))
		if b.skillsManager != nil {
			b.sessionHandler.SetBundledSkillInstaller(func(agentName string, bundled []projecttemplates.BundledSkill) error {
				return projecttemplates.InstallBundledSkills(b.skillsManager, agentName, bundled)
			})
		}
	}
}

// wirePluginSkills makes installed plugins' skills available, read in place
// from each plugin's install folder, and keeps plugin skill names from
// clashing with the Skills folder. It also runs the one-time cleanup of the
// copies older versions made in ~/.agents/skills.
func (b *ServerBuilder) wirePluginSkills() {
	manager := b.pluginHandler.Manager()
	b.skillsManager.SetPluginSkillProvider(func(agentName string) []skills.PluginSkill {
		installed, err := manager.Installed()
		if err != nil {
			return nil
		}
		available := map[string]bool{}
		var provided []skills.PluginSkill
		for _, location := range manager.EnabledSkills(installed) {
			ok, checked := available[location.Plugin]
			if !checked {
				// b.workspaceStore is read at call time: it does not exist yet
				// while handlers are being wired.
				ok = independentSkillProviderAvailableForAgent(b.workspaceStore, installed, agentName, location.Plugin)
				available[location.Plugin] = ok
			}
			if ok {
				provided = append(provided, skills.PluginSkill{Plugin: location.Plugin, Name: location.Name, Dir: location.Dir})
			}
		}
		return provided
	})
	manager.SetSkillNameGuard(func(_ string, names []string) error {
		installedSkills, err := b.skillsManager.PersonalSkills()
		if err != nil {
			return err
		}
		for _, name := range names {
			for _, skill := range installedSkills {
				if strings.EqualFold(skill.Name, name) || strings.EqualFold(filepath.Base(filepath.Dir(skill.Path)), name) {
					return fmt.Errorf("%w: a skill named %q is already in your Skills folder", plugin.ErrSkillNameTaken, name)
				}
			}
		}
		return nil
	})
	cleanLegacyPluginSkills(manager)
}

// cleanLegacyPluginSkills removes, once per data directory, the plugin skill
// copies older versions made in ~/.agents/skills — only those provably Ori's
// own, for a plugin installed here, and unedited.
func cleanLegacyPluginSkills(manager *plugin.Manager) {
	skillsRoot, err := plugin.LegacySkillsRoot()
	if err != nil {
		return
	}
	installed, err := manager.Installed()
	if err != nil {
		logger.Warn("Skipped the one-time cleanup of old plugin skill copies: the plugin registry could not be read", logger.Fields{"error": err.Error()})
		return
	}
	result, ran, err := plugin.CleanLegacyPluginSkillsOnce(config.DefaultDataDir(), skillsRoot, installed)
	if !ran {
		return
	}
	fields := logger.Fields{
		"folder":  skillsRoot,
		"removed": strings.Join(result.Removed, ", "),
		"kept":    strings.Join(result.Kept, "; "),
	}
	if err != nil {
		fields["error"] = err.Error()
		logger.Warn("The one-time cleanup of old plugin skill copies did not finish; it will try again at the next start", fields)
		return
	}
	if len(result.Removed) > 0 || len(result.Kept) > 0 {
		logger.Info("Cleaned up old plugin skill copies in ~/.agents/skills; plugin skills are now read from each plugin's folder", fields)
	}
}

// independentSkillProviderAvailableForAgent binds plugin skill runtime
// resolution back to any split-provider workspace that owns the agent.
// A reviewed plugin update changes generation/fingerprint evidence, so an
// existing role cannot silently start executing the replacement instructions.
func independentSkillProviderAvailableForAgent(store workspace.Store, installed []plugin.InstalledPlugin, agentName, pluginName string) bool {
	if store == nil || strings.TrimSpace(agentName) == "" {
		return true
	}
	targets, err := store.ListActive()
	if err != nil {
		return false
	}
	for _, target := range targets {
		if target == nil {
			continue
		}
		ownsAgent := false
		for _, instance := range target.GetAgentInstances() {
			if strings.EqualFold(strings.TrimSpace(instance.Name), strings.TrimSpace(agentName)) {
				ownsAgent = true
				break
			}
		}
		if !ownsAgent {
			continue
		}
		if state := target.GetAssistantProgramState(); state != nil {
			owner := state.HomeProvider
			if owner == nil && state.GroupTemplate != nil {
				owner = state.GroupTemplate.ProgramHomeOwner
			}
			if owner != nil && strings.EqualFold(owner.PluginID, pluginName) &&
				!plugin.IndependentHomeProviderEvidenceAvailable(installed, owner) {
				return false
			}
		}
		if link := target.GetAssistantProjectLink(); link != nil && link.ProjectProvider != nil &&
			strings.EqualFold(link.ProjectProvider.PluginID, pluginName) &&
			!plugin.IndependentProjectProviderEvidenceAvailable(installed, link.ProjectProvider) {
			return false
		}
		if provenance := target.GetTemplateProvenance(); provenance != nil && provenance.GroupRequirement != nil {
			owner := provenance.GroupRequirement.ProjectProvider
			if owner != nil && strings.EqualFold(owner.PluginID, pluginName) &&
				!plugin.IndependentProjectProviderEvidenceAvailable(installed, owner) {
				return false
			}
		}
	}
	return true
}

// reconcileWorkspaceDesignations applies the same Personal HQ reconciliation
// after startup and after a live workspace-root change. The profile record is
// authoritative, while an unambiguous personal_hq marker in workspace.json is
// portable recovery evidence for a fresh data directory.
func (b *ServerBuilder) seedLocalUserProfile(ctx context.Context) {
	if b.onboardingMgr == nil || b.resetPolicy.SuppressProfileSeed {
		return
	}
	if err := b.onboardingMgr.SeedLocalUserProfile(ctx); err != nil {
		logger.Warn("Failed to seed local user profile", logger.Fields{"error": err})
	}
}

func (b *ServerBuilder) reconcileWorkspaceDesignations(ctx context.Context) error {
	if b == nil || b.personalHQService == nil || b.sessionHandler == nil {
		return nil
	}
	designated, err := b.personalHQService.DesignatedWorkspaceIDs(ctx)
	if err != nil {
		return err
	}
	return b.sessionHandler.BackfillWorkspaceDesignations(ctx, designated)
}

// wireWorkspaceRootUpdater lets a saved Workspace Directory take effect in the
// running process, the same way SetVaultRootUpdater already does for the vault
// root. The settings handler owns the persistence half; this callback owns the
// live half: re-point the folder store at the new root and reconcile the session
// store against it, so pre-existing workspaces and a portable Personal HQ marker
// appear without a restart.
//
// This must run AFTER the folder store exists (Phase 18); during
// initializeHandlers (Phase 17) the session handler has no folder store
// yet and the callback would apply roots to nothing.
//
// The session handler's context is deliberately Background: the reconciles write
// to the session and profile stores, and a client that disconnects mid-save must
// not abandon them half-applied.
func (b *ServerBuilder) wireWorkspaceRootUpdater() {
	if b.settingsHandler == nil || b.sessionHandler == nil {
		return
	}
	sessionHandler := b.sessionHandler
	// First confirmation only: what was created before a Workspace Directory
	// was chosen moves from the staging folder into it, before the root is
	// applied below.
	b.settingsHandler.SetStagedContentMover(func(staging, root string) []string {
		return sessionHandler.MoveStagedContent(context.Background(), staging, root)
	})
	b.settingsHandler.SetWorkspaceRootUpdater(func(root string) (settingshttp.WorkspaceRootRefresh, error) {
		ctx := context.Background()
		refresh, err := sessionHandler.ApplyWorkspaceRoot(ctx, root)
		if err != nil {
			return settingshttp.WorkspaceRootRefresh{}, err
		}
		// The roster follows the root in the same operation: the agents of
		// the new root, the built-in assistant unchanged, nothing moved.
		if composite, ok := b.st.(*store.CompositeStore); ok {
			composite.SetRoot(root)
		}
		if b.pluginHandler != nil {
			b.pluginHandler.FillWorkspaceList(shouldRunWorkspaceStartupMaintenance(b.configManager))
		}
		if err := b.reconcileWorkspaceDesignations(ctx); err != nil {
			logger.Warn("Live workspace designation reconciliation failed", logger.Fields{"error": err.Error()})
			refresh.Warnings = append(refresh.Warnings, "Personal HQ status could not be refreshed")
		}
		return settingshttp.WorkspaceRootRefresh(refresh), nil
	})
}

// wireCalendarOpsSetup constructs the Calendar Ops guided-setup handler. It
// must run AFTER the workspace store exists (Phase 18),
// not during initializeHandlers (Phase 17) where b.workspaceStore is still
// nil -- the handler needs it as its FolderStore.
//
// b.workspaceStore is statically typed as workspace.Store, which does not
// declare GetFolderWorkspace -- calendarhttp.FolderStore requires it
// specifically so template-provenance reads bypass the SQLite-primary Get
// (which always returns TemplateProvenance nil; see sync_store.go's Save
// rehydration comment for the write-side half of this). A runtime type
// assertion is required here since Go checks interface-to-interface
// assignment statically; both concrete stores actually wired in
// initializeWorkspaceStore (*SyncStore, *FileStore) implement it.
func (b *ServerBuilder) wireCalendarOpsSetup() {
	if b.workspaceStore == nil || b.sessionStore == nil {
		return
	}
	folders, ok := b.workspaceStore.(calendarhttp.FolderStore)
	if !ok {
		logger.Warn("Calendar Ops setup handler not wired: workspace store lacks GetFolderWorkspace", logger.Fields{})
		return
	}
	b.calendarOpsHandler = calendarhttp.NewHandler(folders, b.sessionStore, b.mcpRegistry, b.mcpConfigManager, b.userProvider)
	b.calendarOpsHandler.SetAdmissionGate(b.resetWork)
	b.calendarOpsHandler.SetNotes(b.sessionStore)
	if b.macCalendarHost != nil {
		b.calendarOpsHandler.SetMacCalendars(b.macCalendarHost)
	}
	// Each user's connection to the calendars on this Mac lives in the data
	// dir, never in a workspace: its calendar IDs and permission belong to
	// this Mac. Settings reset removes it with the other local integrations.
	b.macCalendarConnections = connections.NewMacCalendarStore(config.DefaultDataDir())
	b.calendarOpsHandler.SetMacConnections(b.macCalendarConnections)
	// The Home portal's door to a Mac connection is the HQ's Calendar station.
	b.calendarOpsHandler.SetCalendarStationURL(func(ctx context.Context) string {
		return workspace.StationURL(b.personalHQSlug(ctx), calendarStationKey)
	})
	if b.meetingPrepStore != nil {
		b.calendarOpsHandler.SetMeetingPreps(b.meetingPrepStore)
	}
}

// wireFileJanitor constructs the File Janitor service and handler.
// Like wireCalendarOpsSetup it runs in the workspace-store
// phase (18) rather than initializeHandlers (17): the service needs the
// composed workspace store to record the approved folder's directory reference
// and read-only MCP binding, and the folder store to resolve where each
// workspace's Janitor state lives on disk.
func (b *ServerBuilder) wireFileJanitor() {
	if b.newFileJanitor == nil || b.workspaceStore == nil || b.workspaceFileStore == nil {
		return
	}
	service := b.newFileJanitor(filejanitor.NewStore(b.workspaceFileStore), b.workspaceStore)
	service.SetExampleMemory(workspace.NewMemoryStore(b.workspaceFileStore))
	b.fileJanitorService = service
	b.fileJanitorHandler = filejanitorhttp.NewHandler(service, b.workspaceStore, b.userProvider)
	b.fileJanitorHandler.SetDownloadsRoot(func(owner, workspaceID string) (string, error) {
		return b.folderAgentService.DownloadsReviewRoot(owner, workspaceID)
	})
	if b.chatHandler != nil {
		b.chatHandler.SetFileCuratorWelcomeReader(service)
		b.chatHandler.SetFilingHistoryReader(service)
	}
	// "Ask <agent> what to send" reaches the Filing agent's own tool-capable
	// model, resolved when the person asks (send_suggestion.go). The turn offers
	// that model one recording tool and nothing else.
	service.SetSuggestionModel(func(workspaceID, agentName string) (filejanitor.SuggestionChat, string, error) {
		chat, ref, err := b.agentToolModel(workspaceID, agentName)
		if err != nil {
			// The same plain sentence a folder agent's first look gives.
			var modelErr *folderlook.ModelError
			if errors.As(err, &modelErr) {
				cause := modelErr.Cause
				if cause.Kind == folderlook.CauseNotConfigured && strings.TrimSpace(cause.Provider) == "" {
					// No provider runs the agent's model at all: name the model, not
					// a placeholder provider.
					model := strings.TrimSpace(cause.Model)
					if model == "" {
						model = "its model"
					}
					return nil, "", &filejanitor.SuggestionModelError{
						Sentence: agentName + " uses " + model + ", which no set-up provider runs. Choose another model for it in its settings.",
						Err:      err,
					}
				}
				if sentence, _ := folderlook.CauseSentence(cause, agentName); sentence != "" {
					sentence = strings.Replace(sentence, "which the look needs", "which a suggestion needs", 1)
					return nil, "", &filejanitor.SuggestionModelError{Sentence: sentence, Err: err}
				}
			}
			return nil, "", err
		}
		return filejanitor.SuggestionChat(chat), ref.Model, nil
	})
}

// wireWorkspaceCapabilities constructs the built-in Workspace Capability
// registry, the install lifecycle service over it, and its HTTP handler, then
// binds each capability's compiled runtime.
//
// Like wireFileJanitor it runs in the workspace-store phase (18): the
// lifecycle service reads and updates the composed workspace store, which does
// not exist during initializeHandlers (17).
//
// Every failure here is contained (FR-145). A registry that will not build, or
// a capability whose runtime cannot be bound, logs and leaves that capability
// unavailable — it never aborts the wiring, and it never prevents the rest of
// the workspace handlers or the server from starting. An unwired handler
// answers 503, which is honest and visible, rather than crashing at request
// time.
func (b *ServerBuilder) wireWorkspaceCapabilities() {
	if b.workspaceStore == nil {
		return
	}

	registry, err := workspacecapability.NewBuiltinRegistry()
	if err != nil {
		// Only reachable if a compiled definition is malformed — a programming
		// error. Capabilities stay unavailable; everything else still starts.
		logger.Error("Workspace capabilities not wired: registry failed to build", logger.Fields{"error": err})
		return
	}
	b.workspaceCapabilityRegistry = registry

	// Runtimes are bound from code, never from configuration: a persisted
	// capability ID is a key into this registry and nothing else (FR-14).
	var legacyProbe workspacecapability.LegacyStateProbe
	if b.fileJanitorService != nil {
		runtime := filejanitor.NewCapabilityRuntime(b.fileJanitorService)
		if err := registry.BindRuntime(workspace.CapabilityFileJanitor, runtime); err != nil {
			// The definition stays listed; its status reports unavailable.
			logger.Warn("File Janitor capability runtime not bound", logger.Fields{"error": err})
		}
		legacyProbe = runtime
		b.fileJanitorCapabilityRuntime = runtime
	}

	if b.backupRecoveryService != nil {
		if err := registry.BindRuntime(workspace.CapabilityBackupRecovery, backuprecovery.NewCapabilityRuntime(b.backupRecoveryService)); err != nil {
			logger.Warn("Backup & Recovery capability runtime unavailable", logger.Fields{})
		}
	}
	service := workspacecapability.NewService(registry, b.workspaceStore)
	if b.pluginHandler != nil {
		service.SetPluginComponentReconciler(pluginworkspace.New(b.pluginHandler.Manager(), b.workspaceStore))
	}
	// Companion creation belongs to the layer that owns the agent store; the
	// capability service only decides whether one is wanted. Without this the
	// offer reports itself unavailable rather than failing obscurely.
	if b.sessionHandler != nil {
		service.SetCompanionProvisioner(sessionhttp.NewCapabilityCompanionProvisioner(b.sessionHandler))
	}
	b.workspaceCapabilityService = service
	if b.fileJanitorService != nil {
		b.fileJanitorService.SetPlacementMemory(workspace.NewMemoryStore(b.workspaceFileStore))
		b.fileJanitorService.SetStationReadHost(func(id, lead string) (filejanitor.StationProcessor, filejanitor.StationChat) {
			p, chat := b.documentsReviewModel(id, lead)
			return filejanitor.StationProcessor{Provider: p.Name, Model: p.Model, Pin: p.Pin, OffDevice: chat != nil}, chat
		}, func() []string { return []string{config.DefaultDataDir(), resolveWorkspaceRoot(b.configManager)} })
		b.fileJanitorService.SetStationHost(func(owner, id string) (filejanitor.StationLook, error) {
			return b.folderAgentService.StationLook(owner, id)
		}, service)
	}
	if b.sessionHandler != nil {
		b.sessionHandler.SetTemplateCapabilityService(service)
	}
	b.workspaceCapabilityHandler = workspacecapabilityhttp.NewHandler(service, b.workspaceStore, b.userProvider)

	b.backfillLegacyCapabilities(registry, legacyProbe)
}

// wireWorkspaceMap constructs the current user's coordinate-map layout storage,
// the ownership service over it, and its HTTP handler.
//
// Like wireWorkspaceCapabilities it runs in the workspace-store phase (18)
// rather than initializeHandlers (17): the service resolves node ownership
// through the composed workspace store, which does not exist yet at 17.
// Capturing a nil store there would have produced a handler that silently
// rejected every placement as "workspace not found".
//
// Failure is contained. Without a session store there is no database to hold a
// layout, so the handler stays unwired and answers 503 — which the Map reads as
// "render deterministic fallback placement, allow read-only pan and zoom, and
// say plainly that positions cannot be saved" (FR-105). That is a usable map,
// and it is a far better outcome than refusing to start the server over a
// spatial preference.
func (b *ServerBuilder) wireWorkspaceMap() {
	if b.workspaceStore == nil || b.sessionStore == nil {
		logger.Warn("Workspace map layout not wired: no workspace store or database", logger.Fields{})
		return
	}
	db := b.sessionStore.DB()
	if db == nil {
		logger.Warn("Workspace map layout not wired: session store has no database", logger.Fields{})
		return
	}
	b.workspaceMapStore = workspacemap.NewSQLiteStore(db)
	// Cluster moves resolve their members from the live hierarchy inside the
	// write transaction, so a district commits whatever it actually contains at
	// commit time rather than what a browser tab drew (#292 FR-86).
	b.workspaceMapStore.SetDescendantResolver(workspacemap.NewDescendantResolver(b.workspaceStore))
	b.workspaceMapService = workspacemap.NewService(b.workspaceMapStore, b.workspaceStore)
	b.workspaceMapHandler = workspacemaphttp.NewHandler(b.workspaceMapService, b.userProvider)
}

// wireAgentMap constructs the current user's agent-map layout storage, the
// existence-checking service over it, and its HTTP handler.
//
// It needs only the database and the agent store, so unlike wireWorkspaceMap it
// has no workspace-store dependency and no descendant resolver — the Agent Map
// draws no districts (agents-page-ux FR-61).
//
// The handler resolves its service through a closure rather than capturing it,
// because handlers are wired in an earlier phase than some of what they depend
// on and a captured nil fails silently. Here the service is already built by
// the time this runs, but the closure costs nothing and removes the ordering
// question entirely.
//
// Failure is contained the same way: without a database there is nowhere to
// hold a layout, so the handler stays unwired and answers 503, which the Map
// reads as "render automatic placement, allow read-only pan and zoom, and say
// plainly that positions cannot be saved".
func (b *ServerBuilder) wireAgentMap() {
	if b.sessionStore == nil {
		logger.Warn("Agent map layout not wired: no database", logger.Fields{})
		return
	}
	db := b.sessionStore.DB()
	if db == nil {
		logger.Warn("Agent map layout not wired: session store has no database", logger.Fields{})
		return
	}
	if b.st == nil {
		logger.Warn("Agent map layout not wired: no agent store", logger.Fields{})
		return
	}

	agentStore := b.st
	cliRegistry := b.cliAgentRegistry
	// One read-only question, asked two ways: the store drops orphaned rows on
	// read, and the service refuses to anchor an agent that does not exist.
	// Neither can mutate an agent — listing names is all either can do.
	//
	// The list must cover exactly what the ROSTER draws, which is the stored
	// agents PLUS the auto-detected CLI agents. Those live in the registry
	// rather than in the agent store, so a lister built from the store alone
	// refuses to anchor Claude Code — and because a move materializes every
	// tile's anchor in one patch, one unknown name fails the whole drag.
	lister := func() []string {
		names := agentStore.ListAgents()
		if cliRegistry != nil {
			for _, info := range cliRegistry.List() {
				if !info.Available {
					continue
				}
				names = append(names, agenthttp.CLIAgentDisplayName(info.Backend))
			}
		}
		return names
	}

	b.agentMapStore = agentmap.NewSQLiteStore(db)
	b.agentMapStore.SetAgentLister(agentListerFunc(lister))
	b.agentMapService = agentmap.NewService(b.agentMapStore, agentmap.AgentListerLookup{List: lister})
	service := b.agentMapService
	b.agentMapHandler = agentmaphttp.NewHandler(
		func() agentmaphttp.LayoutService { return service },
		b.userProvider,
	)
	// The store is published onto the Storage facade in createDomainFacades
	// (phase 25), NOT here: that phase constructs a replacement facade object,
	// so a field set on the current one at this point is discarded.
}

// agentListerFunc adapts a name-listing closure to agentmap.AgentLister.
type agentListerFunc func() []string

func (f agentListerFunc) ListAgents() []string { return f() }

// backfillLegacyCapabilities records the file-janitor install for workspaces
// that were already using File Janitor before capabilities existed
// (FR-125).
//
// It runs on every startup and is idempotent: a workspace that already holds
// the record is skipped, so repeated boots cannot duplicate anything. It writes
// only the install record — no folder is granted, no watcher registered, and no
// schedule enabled, so a workspace's automation is exactly as active after the
// backfill as it was before (FR-130).
//
// A failure here degrades the backfill alone. Migration is a convenience that
// makes an existing workspace's capability visible; it is not a precondition
// for the server, the workspace, or the Janitor itself to work.
func (b *ServerBuilder) backfillLegacyCapabilities(registry *workspacecapability.Registry, probe workspacecapability.LegacyStateProbe) {
	store, ok := b.workspaceStore.(workspacecapability.MigrationWorkspaceStore)
	if !ok {
		logger.Warn("File Janitor backfill skipped: workspace store cannot list workspaces", logger.Fields{})
		return
	}
	workspacecapability.NewMigrator(registry, store, probe).Run()

	// Cross-workspace folder conflicts are prevented at setup from this release
	// on, but an existing install can already have two workspaces tidying the
	// same folder — nothing stopped it before. Reconcile those once at startup:
	// it preserves every folder and all state, keeps the earliest owner running,
	// and pauses later conflicts with a repairable explanation.
	if b.fileJanitorService != nil {
		if ids, err := store.List(); err == nil {
			b.fileJanitorService.ReconcileOverlappingRoots(ids)
		}
	}
}

// wireRuntimeCapabilities constructs the generalized runtime contract service
// before Setup Wizard and orchestration consume it. The built-in registry
// reserves every authorable adapter key with honest unavailable behavior until
// task-execution wiring can bind its trusted agent resolver and platform probe.
func (b *ServerBuilder) wireRuntimeCapabilities() {
	if b.workspaceStore == nil {
		return
	}
	folders, ok := b.workspaceStore.(runtimecapability.Store)
	if !ok {
		logger.Warn("Runtime capabilities not wired: workspace store lacks canonical folder access", logger.Fields{})
		return
	}
	registry, err := runtimecapability.NewBuiltinRegistry()
	if err != nil {
		logger.Warn("Runtime capability registry unavailable", logger.Fields{"category": "registry_initialization_failed"})
		return
	}
	service := runtimecapability.NewService(folders, registry)
	b.runtimeCapabilityRegistry = registry
	b.runtimeCapabilityService = service
	b.runtimeCapabilityHandler = runtimecapabilityhttp.NewHandler(service, b.workspaceStore, b.userProvider)
	b.runtimeCapabilityHandler.SetGrantDelegator(service)
}

// wireSetupWizard constructs the shared blueprint Setup Wizard: its compiled
// adapter registry, the lifecycle service, and the workspace-scoped HTTP
// handler. It runs in the workspace-store phase (18) for the same reason as
// wireCalendarOpsSetup — the service reads and writes the
// workspace's canonical folder record, which does not exist until this phase.
//
// The store must expose GetFolderWorkspace: the wizard snapshot and its
// progress are workspace.json-only fields, so the SQLite-primary Get reports
// them as absent and every workspace would look like it had never started
// setup. Without a folder-capable store the wizard stays unwired, which
// surfaces as an honest 503 rather than a wizard that silently forgets.
func (b *ServerBuilder) wireSetupWizard() {
	if b.workspaceStore == nil {
		return
	}
	folders, ok := b.workspaceStore.(setupwizard.Store)
	if !ok {
		logger.Warn("Setup Wizard not wired: workspace store lacks GetFolderWorkspace", logger.Fields{})
		return
	}
	registry := setupwizard.NewRegistry()
	b.setupWizardRegistry = registry
	// Domain adapters are registered from code, never from configuration: a
	// manifest's adapter name is a key into this registry and nothing else.
	var intakeSources *blueprintintake.SourceService
	var intakeWorkflow *blueprintintake.Service
	if b.workspaceFileStore != nil {
		intakeService := blueprintintake.NewSourceService(folders, b.workspaceFileStore)
		intakeService.SetProviderResolver(func(ctx context.Context, workspaceID string) (blueprintintake.ModelProvider, error) {
			if b.runtimeResolver == nil {
				return blueprintintake.ModelProvider{}, fmt.Errorf("agent runtime resolver is unavailable")
			}
			ws, err := folders.GetFolderWorkspace(workspaceID)
			if err != nil || ws == nil {
				return blueprintintake.ModelProvider{}, fmt.Errorf("workspace is unavailable")
			}
			agentName := ws.EntryAgentName()
			nodeID := ""
			for _, instance := range ws.AgentInstances {
				if strings.EqualFold(strings.TrimSpace(instance.Name), agentName) {
					nodeID = instance.NodeID
					break
				}
			}
			resolved, err := b.runtimeResolver.ResolveAgentForWorkspace(agentName, workspaceID, nodeID)
			if err != nil || resolved == nil || resolved.Agent == nil {
				return blueprintintake.ModelProvider{}, fmt.Errorf("workspace entry agent is unavailable")
			}
			provider := strings.TrimSpace(resolved.Agent.Settings.Provider)
			if b.taskHandler != nil {
				provider = b.taskHandler.ResolveProviderName(provider, resolved.Agent.Settings.Model)
			}
			return blueprintintake.ModelProvider{Name: provider, Local: llm.IsLocalProviderName(provider)}, nil
		})
		intakeService.SetPathSelections(b.pathSelectionStore)
		b.blueprintIntakeService = intakeService
		proposalStore := blueprintintake.NewProposalStore(b.workspaceFileStore)
		runner := blueprintintake.NewIntakeRunner(folders, intakeService, b.skillsManager, b.taskHandler)
		if os.Getenv("ORI_DEV_BLUEPRINT_INTAKE_STUB") == "1" {
			runner = blueprintintake.NewDemoIntakeRunner(folders, intakeService, b.skillsManager)
		}
		applyService := blueprintintake.NewApplyService(proposalStore, workspace.NewTicketService(b.workspaceStore))
		applyService.SetMemoryWriter(workspace.NewMemoryStore(b.workspaceFileStore))
		applyService.SetNoteWriter(b.sessionStore)
		if b.calendarOpsHandler != nil {
			applyService.SetCalendarWriter(calendarIntakeWriter{handler: b.calendarOpsHandler})
		}
		workflow := blueprintintake.NewService(intakeService, runner, proposalStore, applyService)
		b.blueprintReintakeService = blueprintintake.NewReintakeService(intakeService, runner, proposalStore, applyService)
		b.blueprintIntakeWorkflow = workflow
		b.blueprintIntakeHandler = blueprintintakehttp.NewHandler(intakeService, b.workspaceStore, b.userProvider)
		b.blueprintIntakeHandler.SetWorkflow(workflow)
		b.blueprintIntakeHandler.SetUserStore(b.userStore)
		intakeSources = intakeService
		intakeWorkflow = workflow
	}
	b.blueprintIntakeSetupAdapter = blueprintintakewizard.NewSetupAdapter(intakeSources, intakeWorkflow)
	if err := registry.Register(b.blueprintIntakeSetupAdapter); err != nil {
		logger.Warn("Blueprint Intake setup adapter not registered", logger.Fields{"error": err})
	}
	if b.calendarOpsHandler != nil {
		if folders, ok := b.workspaceStore.(calendarhttp.FolderStore); ok {
			adapter := calendarhttp.NewSetupAdapter(b.calendarOpsHandler, folders)
			if err := registry.Register(adapter); err != nil {
				logger.Warn("Calendar Ops setup adapter not registered", logger.Fields{"error": err})
			}
		}
	}
	if b.githubHandler != nil {
		if folders, ok := b.workspaceStore.(githubhttp.WorkspaceStore); ok {
			adapter := githubhttp.NewSetupAdapter(b.githubHandler.Connection(), folders)
			if err := registry.Register(adapter); err != nil {
				logger.Warn("GitHub Ops setup adapter not registered", logger.Fields{"error": err})
			}
		}
	}
	if b.fileJanitorService != nil {
		adapter := filejanitor.NewSetupAdapter(b.fileJanitorService)
		b.fileJanitorSetupAdapter = adapter
		if err := registry.Register(adapter); err != nil {
			logger.Warn("File Janitor setup adapter not registered", logger.Fields{"error": err})
		}
	}
	// This bridge resolves the canonical actor itself and reads stored facts
	// only. Neither Evaluate nor Confirm can grant access or run a check.
	if err := registry.Register(backuprecovery.NewSetupAdapter(backuprecovery.NewSetupReader(b.backupRecoveryService, b.userProvider))); err != nil {
		logger.Warn("Backup & Recovery setup adapter not registered", logger.Fields{"error": err})
	}
	service := setupwizard.NewService(folders, registry)
	service.SetRuntimeService(b.runtimeCapabilityService)
	service.SetBlueprintLookup(b.blueprintWizardLookup())
	b.setupWizardService = service
	b.setupWizardHandler = setupwizardhttp.NewHandler(service, b.workspaceStore, b.userProvider)

	// The completion hook is a single slot, so its consumers are composed here.
	//
	// When setup first passes, the blueprint's `setup: true` help task is marked
	// complete — no model call, no agent run. The wizard did the work; the task
	// only ever explained it.
	var onReady []setupwizard.CompletionHook
	if b.sessionHandler != nil {
		sessionHandler := b.sessionHandler
		onReady = append(onReady, func(_ context.Context, workspaceID string) {
			sessionHandler.CompleteSetupHelpTaskOnWizardReady(workspaceID)
		})
	}
	// A File Janitor workspace reaching ready completes Mission 02, Tidy your
	// Downloads (tasks/prd-starter-missions.md FR10).
	onReady = append(onReady, b.completeShowFolderOnWizardReady, b.notifyWorkspaceWelcomeReady)
	service.SetCompletionHook(composeCompletionHooks(onReady...))
	if b.fileJanitorHandler != nil {
		b.fileJanitorHandler.SetOnInitialSelectedScan(func(ctx context.Context, id string) {
			// Use the real readiness hook for Show Folder and the newly
			// prepared result for First Look (a real empty result counts too).
			// Reopening and receipt replay do not pass through this hook.
			status, err := service.Status(ctx, id)
			if err == nil && status.Ready() && b.progressionEngine != nil {
				b.progressionEngine.Complete(progression.FolderFirstLookQuestID)
			}
		})
	}
	if b.sessionHandler != nil {
		// This runs only on the user's explicit successful preparation request,
		// not from update recovery. Preserve the wizard's canonical derivation.
		b.sessionHandler.SetWorkspacePreparationCompleted(func(ctx context.Context, id string) error {
			_, err := service.Status(ctx, id)
			if err == nil {
				b.notifyWorkspaceWelcomeReady(ctx, id)
			}
			return err
		})
	}
}

// blueprintWizardLookup resolves a blueprint by the template ID a workspace
// recorded, for backfilling workspaces that predate their blueprint's wizard.
//
// It reads the template library at lookup time rather than caching it, because
// the library is editable at runtime and a stale cache would backfill a wizard
// the blueprint no longer declares. The read happens once per workspace — the
// snapshot is written into the workspace and never re-read — so the cost is
// paid on one page load, not on every one.
func (b *ServerBuilder) blueprintWizardLookup() setupwizard.BlueprintLookup {
	return func(templateID string) (setupwizard.Blueprint, bool) {
		root := resolveTemplatesRoot(b.configManager)
		if strings.TrimSpace(root) == "" {
			return setupwizard.Blueprint{}, false
		}
		tpl, err := projecttemplates.FindLibraryTemplateWithCatalog(root, templateID, templateRuntimeCatalog{
			capabilities: b.workspaceCapabilityRegistry,
			runtimes:     b.runtimeCapabilityRegistry,
		})
		if err != nil || !tpl.HasSetupWizard() || tpl.HasInvalidSetupWizard() {
			return setupwizard.Blueprint{}, false
		}
		blueprint := setupwizard.Blueprint{
			ID:                     tpl.ID,
			Name:                   tpl.Name,
			Version:                tpl.BuiltinVersion,
			Wizard:                 tpl.SetupWizard,
			RuntimeRequirements:    tpl.RuntimeRequirements,
			DirectoryRequirements:  tpl.DirectoryRequirements,
			AutomationRecipes:      tpl.AutomationRecipes,
			IntakeRequirements:     tpl.IntakeRequirements,
			CapabilityRequirements: tpl.CapabilityRequirements,
			Plugins:                tpl.Tools.Plugins,
			PluginSources:          tpl.Tools.PluginSources,
		}
		return blueprint, true
	}
}

// wireFileJanitorMover gives the Janitor its execution mechanism: the
// workspace's own root-scoped filesystem MCP binding.
//
// Split from wireFileJanitor because the runtime resolver is built later
// in the same phase. Until this runs the service has no mover, and an apply
// fails loudly rather than pretending — which is the right failure: a Janitor
// that cannot move files must say so, not silently report success.
func (b *ServerBuilder) wireFileJanitorMover() {
	if b.fileJanitorService == nil || b.runtimeResolver == nil || b.mcpRegistry == nil {
		return
	}
	// The Trash mechanism is Ori's own recoverable-Trash abstraction, never
	// filesystem MCP: delete_file unlinks, and an unlinked file has no restore
	// token and no way back.
	b.fileJanitorService.SetTrash(filejanitor.NewPlatformTrash())
	mover := filejanitor.NewMCPMover(
		b.workspaceStore,
		b.runtimeResolver,
		janitorToolCaller{registry: b.mcpRegistry},
	)
	// The connector is a process; it may not be running when the first approved
	// move arrives. Lazy-start it the same way the chat path does.
	mover.SetStarter(b.mcpRegistry)
	b.fileJanitorService.SetMover(mover)
}

// janitorToolCaller adapts the MCP registry to the narrow caller the Janitor
// needs: whether the tool reported an error, not what it returned. What
// actually happened to the file is decided against the filesystem.
type janitorToolCaller struct{ registry *mcp.Registry }

func (c janitorToolCaller) CallTool(ctx context.Context, serverName, toolName string, arguments map[string]any) (bool, error) {
	result, err := c.registry.CallTool(ctx, serverName, toolName, arguments)
	if err != nil {
		return false, err
	}
	if result == nil {
		return true, nil
	}
	return result.IsError, nil
}

// wireCalendarOpsPrepTaskExecutor gives the already-constructed Calendar Ops
// handler its task executor. Split out from wireCalendarOpsSetup because
// b.workspaceOrchestrator does not exist until initializeWorkspaceOrchestrator
// (Phase 22), which runs after the workspace-store phase (18) where
// wireCalendarOpsSetup itself is called -- same later-phase-dependency
// pattern described by the other workspace-backed services.
func (b *ServerBuilder) wireCalendarOpsPrepTaskExecutor() {
	if b.calendarOpsHandler == nil || b.workspaceOrchestrator == nil {
		return
	}
	b.calendarOpsHandler.SetTaskExecutor(b.workspaceOrchestrator)
}

// wireMailboxRuntime wires the Personal HQ / workspace mailbox read-link-send
// runtime: a Gmail provider over the Vault-backed credential resolver, the
// access gate, the HQ + workspace email linkers, the Daily Brief email source,
// and the confirm-gated send broker.
//
// It must be called AFTER the workspace store exists (Phase 18), not during
// initializeHandlers (Phase 17) where b.workspaceStore is still nil — otherwise
// the whole block was silently skipped and every email endpoint reported
// "unavailable". Downstream consumers capture valid state: the workspace tool
// factory is built at Phase 20 and the Daily Brief at Phase 22.6, both after
// this runs.
func (b *ServerBuilder) wireMailboxRuntime() {
	if b.workspaceStore == nil || b.vaultStore == nil {
		return
	}
	gmailProvider := mailbox.NewGmailProvider(mailboxvault.NewResolver(b.vaultStore))
	// Reads go to the reader for how each account was connected: the Gmail API
	// for Google sign-in, IMAP for a password or app password. Sending stays on
	// the Gmail provider below; a password account cannot send yet.
	logins := mailboxvault.NewLoginResolver(b.vaultStore)
	reader := mailbox.NewRoutingProvider(logins, gmailProvider, mailbox.NewIMAPProvider(logins))
	cachedProvider := mailbox.NewCachingProvider(reader)
	b.mailboxAccess = newMailboxAccess(b.workspaceStore, b.vaultStore, cachedProvider)
	// Credential teardown and consolidation invalidate cached reads through this.
	b.mailboxInvalidator = cachedProvider
	// The Gmail credential sink was built in Phase 17 without a workspace store;
	// proven consolidation needs one, so it is attached here.
	if b.gmailSink != nil {
		b.gmailSink.lifecycle = newCredentialLifecycle(b.vaultStore, b.workspaceStore, cachedProvider)
	}
	if b.chatHandler != nil {
		b.chatHandler.SetMailboxAccess(b.mailboxAccess)
	}
	// Email connect/disconnect: manage an email MCP binding on the target
	// workspace, with disconnect cache invalidation. The same service backs both
	// the HQ-scoped endpoints (designated HQ) and the workspace-scoped endpoints
	// (Email Ops and other owned workspaces).
	// Deterministic email readiness: setup state and task preconditions come from
	// the actual connection/vault/binding state, never from an agent's report of
	// what it thinks it set up (FR 32, 33).
	var vaultCatalog connections.VaultCatalog
	if b.vaultStore != nil {
		vaultCatalog = newConnectionVaultCatalog(b.vaultStore)
	}
	readiness := newEmailReadinessEvaluator(b.connStore, vaultCatalog, b.workspaceStore, b.vaultStore)
	// The orchestration task handler that consumes this is built later
	// (Phase 21), so stash it rather than wiring a handler that is still nil.
	b.emailReadiness = readiness
	// The Setup Wizard's Email adapter is registered here, not with the other
	// adapters, because this evaluator is what it reads and it does not exist
	// until now. Registering it earlier would silently produce an adapter that
	// reports "unavailable" forever.
	b.wireEmailSetupAdapter(b.setupWizardRegistry)
	// The workspace-scoped link needs no Personal HQ, so the linker exists
	// whenever the stores do; the Email Ops setup quest links through it too.
	linker := newMailboxLinkerService(b.personalHQService, b.workspaceStore, b.vaultStore, cachedProvider)
	linker.readiness = readiness
	b.mailboxLinker = linker
	// The "Needs you" list reads through the same cache as the agent tools.
	b.wireNeedsYou(cachedProvider)
	if b.personalHQHandler != nil && b.personalHQService != nil {
		b.personalHQHandler.SetMailboxLinker(linker)
		b.personalHQHandler.SetWorkspaceMailboxLinker(linker)
	}
	// Grounded email attention for the Daily Brief: reads the connected account
	// (Email Ops workspace first, legacy HQ binding as fallback) through the
	// same cached provider. No second brief service/scheduler. The Email Ops
	// resolver reads through the FileStore so it sees template provenance.
	if b.personalHQService != nil {
		emailOpsSource := func() workspace.EmailOpsWorkspaceSource {
			if b.workspaceFileStore == nil {
				return nil
			}
			return b.workspaceFileStore
		}
		briefMailbox := newDailyBriefMailboxSource(b.personalHQService, b.workspaceStore, b.vaultStore, cachedProvider, emailOpsSource)
		briefMailbox.triage = b.emailTriage
		b.dailyBriefMailbox = briefMailbox
	}
	// Confirm-gated send broker: the ONLY send path. The raw (uncached) Gmail
	// provider is the sender; sends re-authorize via the send policy and emit
	// metadata-only audit events.
	if b.personalHQService != nil {
		broker := mailbox.NewBroker(
			gmailProvider,
			&sendAuthorizer{hq: b.personalHQService, workspaces: b.workspaceStore},
			logAuditSink{},
		)
		replies := newReplyService(b.personalHQService, b.workspaceStore, b.vaultStore, cachedProvider, broker)
		if b.personalHQHandler != nil {
			b.personalHQHandler.SetReplyService(replies)
		}
		// The reply service is also the agent-facing drafter (mail_draft_reply).
		b.mailDrafter = replies
		if b.chatHandler != nil {
			b.chatHandler.SetMailDrafter(replies)
		}
	}
}

func (b *ServerBuilder) registerWorkspaceRunTaskValidationMirror() {
	store := b.workspaceRunStore
	if store == nil {
		workspace.SetTaskValidationMirror(nil)
		return
	}
	workspace.SetTaskValidationMirror(func(workspaceID, taskID, runID string, validation workspace.TaskValidationResult) {
		output := taskValidationToWorkspaceRunOutput(taskID, validation)
		if err := store.SetTaskOutput(context.Background(), workspaceID, runID, output); err != nil {
			logger.Warn("Failed to mirror task output validation to workspace run", logger.Fields{
				"workspace_id": workspaceID,
				"task_id":      taskID,
				"run_id":       runID,
				"error":        err,
			})
		}
		mirrorTaskOutputArtifacts(context.Background(), store, workspaceID, runID, taskID, validation)
	})
}

func mirrorTaskOutputArtifacts(ctx context.Context, store workspacerun.Store, workspaceID, runID, taskID string, validation workspace.TaskValidationResult) {
	if store == nil || strings.TrimSpace(workspaceID) == "" || strings.TrimSpace(runID) == "" {
		return
	}
	baseMetadata := map[string]any{
		"task_id":           taskID,
		"contract_version":  validation.ContractVersion,
		"validation_status": string(validation.ValidationStatus),
		"storage_status":    string(validation.StorageStatus),
	}
	if validation.NormalizedRow != nil {
		if data, err := json.Marshal(validation.NormalizedRow); err == nil {
			_, _ = store.AddArtifact(ctx, workspaceID, runID, workspacerun.NewArtifact(
				runID,
				workspacerun.ArtifactTaskNormalizedRow,
				workspacerun.ArtifactInline(data),
				workspacerun.ArtifactMetadata(baseMetadata),
			))
		}
	}
	if data, err := json.Marshal(validation); err == nil {
		_, _ = store.AddArtifact(ctx, workspaceID, runID, workspacerun.NewArtifact(
			runID,
			workspacerun.ArtifactTaskOutputValidation,
			workspacerun.ArtifactInline(data),
			workspacerun.ArtifactMetadata(baseMetadata),
		))
	}
	if strings.TrimSpace(validation.RepairStatus) != "" {
		repair := map[string]any{
			"task_id":           taskID,
			"contract_version":  validation.ContractVersion,
			"repair_status":     validation.RepairStatus,
			"validation_status": validation.ValidationStatus,
			"error_count":       len(validation.Errors),
		}
		if data, err := json.Marshal(repair); err == nil {
			_, _ = store.AddArtifact(ctx, workspaceID, runID, workspacerun.NewArtifact(
				runID,
				workspacerun.ArtifactTaskOutputRepair,
				workspacerun.ArtifactInline(data),
				workspacerun.ArtifactMetadata(baseMetadata),
			))
		}
	}
	receipt := map[string]any{
		"task_id":           taskID,
		"contract_version":  validation.ContractVersion,
		"storage_status":    validation.StorageStatus,
		"validation_status": validation.ValidationStatus,
		"error_count":       len(validation.Errors),
	}
	if data, err := json.Marshal(receipt); err == nil {
		_, _ = store.AddArtifact(ctx, workspaceID, runID, workspacerun.NewArtifact(
			runID,
			workspacerun.ArtifactTaskStorageReceipt,
			workspacerun.ArtifactInline(data),
			workspacerun.ArtifactMetadata(baseMetadata),
		))
	}
}

func taskValidationToWorkspaceRunOutput(taskID string, validation workspace.TaskValidationResult) workspacerun.TaskOutputSummary {
	errors := make([]workspacerun.TaskOutputValidationError, 0, len(validation.Errors))
	for _, item := range validation.Errors {
		errors = append(errors, workspacerun.TaskOutputValidationError{
			Code:     item.Code,
			Column:   item.Column,
			Message:  item.Message,
			Expected: append([]string(nil), item.Expected...),
			Actual:   append([]string(nil), item.Actual...),
		})
	}
	return workspacerun.TaskOutputSummary{
		TaskID:           taskID,
		ValidationStatus: string(validation.ValidationStatus),
		StorageStatus:    string(validation.StorageStatus),
		ContractVersion:  validation.ContractVersion,
		ValidatedAt:      validation.ValidatedAt,
		ErrorCount:       len(validation.Errors),
		Errors:           errors,
		RawOutputRef:     validation.RawOutputRef,
		NormalizedRowRef: validation.NormalizedRowRef,
		RepairStatus:     validation.RepairStatus,
		ManualApproval:   validation.ManualApproval != nil || validation.ValidationStatus == workspace.TaskValidationManuallyApproved,
	}
}

func (b *ServerBuilder) syncPlaywrightBrowserSettings(utility config.UtilitySettings) {
	if b == nil || b.mcpConfigManager == nil || b.mcpRegistry == nil {
		return
	}

	current, err := b.mcpConfigManager.GetServer("playwright")
	if err != nil || current == nil {
		return // Playwright MCP is not configured.
	}

	desired := *current
	desired.Env = resolvePlaywrightEnv(desired.Env, utility)
	if stringMapEqual(current.Env, desired.Env) {
		return
	}

	if err := b.mcpConfigManager.UpdateServer(desired); err != nil {
		logger.Warn("failed to persist Playwright MCP browser settings", logger.Fields{"error": err})
		return
	}

	wasRunning := false
	status, statusErr := b.mcpRegistry.GetServerStatus("playwright")
	if statusErr == nil {
		wasRunning = status == mcp.StatusRunning || status == mcp.StatusStarting || status == mcp.StatusRestarting
	}

	if err := b.mcpRegistry.RemoveServer("playwright"); err != nil && !strings.Contains(strings.ToLower(err.Error()), "not found") {
		logger.Warn("failed to reload Playwright MCP server after settings update", logger.Fields{"error": err})
		return
	}

	if err := b.mcpRegistry.AddServer(desired); err != nil {
		logger.Warn("failed to re-register Playwright MCP server after settings update", logger.Fields{"error": err})
		return
	}

	if wasRunning {
		if err := b.mcpRegistry.StartServer("playwright"); err != nil {
			logger.Warn("failed to restart Playwright MCP server after settings update", logger.Fields{"error": err})
		}
	}
}

func resolvePlaywrightEnv(existing map[string]string, utility config.UtilitySettings) map[string]string {
	next := make(map[string]string, len(existing))
	for k, v := range existing {
		next[k] = v
	}

	browserChoice := normalizePlaywrightBrowserChoice(utility.PlaywrightBrowser)
	executablePath := strings.TrimSpace(utility.PlaywrightExecutable)
	if browserChoice == "auto" && executablePath == "" {
		// No explicit override requested; preserve existing server-level configuration.
		return next
	}

	if browserChoice == "brave" {
		if executablePath == "" {
			executablePath = detectDefaultBraveExecutablePath()
		}
		browserChoice = "chrome"
	}

	delete(next, "PLAYWRIGHT_MCP_BROWSER")
	delete(next, "PLAYWRIGHT_MCP_EXECUTABLE_PATH")

	if browserChoice != "auto" {
		next["PLAYWRIGHT_MCP_BROWSER"] = browserChoice
	}
	if executablePath != "" {
		next["PLAYWRIGHT_MCP_EXECUTABLE_PATH"] = executablePath
	}

	return next
}

func normalizePlaywrightBrowserChoice(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "chrome", "firefox", "webkit", "msedge", "brave":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "auto"
	}
}

type calendarIntakeWriter struct {
	handler *calendarhttp.Handler
}

func (w calendarIntakeWriter) Availability(ctx context.Context, workspaceID string) (bool, string, error) {
	return w.handler.IntakeCreateAvailability(ctx, workspaceID)
}

func (w calendarIntakeWriter) Create(ctx context.Context, workspaceID string, input blueprintintake.CalendarEventInput) (string, error) {
	return w.handler.PreviewAndConfirmReviewedEvent(ctx, workspaceID, calendarhttp.ReviewedEventInput{Title: input.Title, Start: input.Start, End: input.End, TimeZone: input.Start.Location().String(), Location: input.Location, Description: input.Description})
}

func (w calendarIntakeWriter) Update(ctx context.Context, workspaceID, eventID string, input blueprintintake.CalendarEventInput) (string, error) {
	return w.handler.PreviewAndConfirmReviewedEvent(ctx, workspaceID, calendarhttp.ReviewedEventInput{EventID: eventID, Title: input.Title, Start: input.Start, End: input.End, TimeZone: input.Start.Location().String(), Location: input.Location, Description: input.Description})
}

func detectDefaultBraveExecutablePath() string {
	candidates := []string{}

	switch runtime.GOOS {
	case "darwin":
		candidates = append(candidates, "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser")
	case "linux":
		candidates = append(candidates,
			"/usr/bin/brave-browser",
			"/usr/bin/brave-browser-stable",
			"/snap/bin/brave",
		)
	case "windows":
		programFiles := strings.TrimSpace(os.Getenv("ProgramFiles"))
		programFilesX86 := strings.TrimSpace(os.Getenv("ProgramFiles(x86)"))
		if programFiles != "" {
			candidates = append(candidates, filepath.Join(programFiles, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"))
		}
		if programFilesX86 != "" {
			candidates = append(candidates, filepath.Join(programFilesX86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"))
		}
	}

	for _, candidate := range candidates {
		if candidate == "" {
			continue
		}
		// #nosec G703 -- candidates are fixed browser install locations plus the OS-owned ProgramFiles roots.
		if _, err := os.Stat(candidate); err == nil {
			return candidate
		}
	}

	return ""
}

func stringMapEqual(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for key, value := range a {
		if b[key] != value {
			return false
		}
	}
	return true
}
