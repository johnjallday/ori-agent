// Package server provides the HTTP server for the Ori Agent application.
// This file implements the ServerBuilder pattern for constructing server instances
// with proper dependency injection and testability.
package server

import (
	"context"
	"fmt"
	"os"
	"sync/atomic"
	"time"

	"github.com/johnjallday/ori-agent/internal/actioncenterhttp"
	agenthttp "github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/agentmap"
	"github.com/johnjallday/ori-agent/internal/agentmaphttp"
	"github.com/johnjallday/ori-agent/internal/backuprecovery"
	"github.com/johnjallday/ori-agent/internal/backuprecoveryhttp"
	"github.com/johnjallday/ori-agent/internal/beeperhttp"
	"github.com/johnjallday/ori-agent/internal/blueprintintake"
	"github.com/johnjallday/ori-agent/internal/blueprintintakehttp"
	"github.com/johnjallday/ori-agent/internal/blueprintintakewizard"
	"github.com/johnjallday/ori-agent/internal/briefcontacts"
	"github.com/johnjallday/ori-agent/internal/calendarhttp"
	"github.com/johnjallday/ori-agent/internal/characterhttp"
	"github.com/johnjallday/ori-agent/internal/chathttp"
	"github.com/johnjallday/ori-agent/internal/cliagent"
	"github.com/johnjallday/ori-agent/internal/cliagenthttp"
	"github.com/johnjallday/ori-agent/internal/client"
	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/connections"
	"github.com/johnjallday/ori-agent/internal/connectionshttp"
	"github.com/johnjallday/ori-agent/internal/continuityprep"
	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/internal/dailybriefhttp"
	"github.com/johnjallday/ori-agent/internal/devicehttp"
	"github.com/johnjallday/ori-agent/internal/economy"
	"github.com/johnjallday/ori-agent/internal/economyhttp"
	"github.com/johnjallday/ori-agent/internal/emailsetuphttp"
	"github.com/johnjallday/ori-agent/internal/emailtriage"
	"github.com/johnjallday/ori-agent/internal/evolution"
	"github.com/johnjallday/ori-agent/internal/evolutionhttp"
	"github.com/johnjallday/ori-agent/internal/externalagents"
	"github.com/johnjallday/ori-agent/internal/externalagentshttp"
	"github.com/johnjallday/ori-agent/internal/externalmemory"
	"github.com/johnjallday/ori-agent/internal/externalmemoryhttp"
	"github.com/johnjallday/ori-agent/internal/fileshttp"
	"github.com/johnjallday/ori-agent/internal/filewatcher"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderagenthttp"
	"github.com/johnjallday/ori-agent/internal/followup"
	"github.com/johnjallday/ori-agent/internal/gateway"
	"github.com/johnjallday/ori-agent/internal/githubhttp"
	"github.com/johnjallday/ori-agent/internal/grouprequirements"
	"github.com/johnjallday/ori-agent/internal/homeupgrade"
	"github.com/johnjallday/ori-agent/internal/learningmissions"
	"github.com/johnjallday/ori-agent/internal/linkcontext"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/location"
	"github.com/johnjallday/ori-agent/internal/locationhttp"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/maccalendar"
	"github.com/johnjallday/ori-agent/internal/macwake"
	"github.com/johnjallday/ori-agent/internal/mapactivity"
	"github.com/johnjallday/ori-agent/internal/mapactivityhttp"
	"github.com/johnjallday/ori-agent/internal/mcp"
	"github.com/johnjallday/ori-agent/internal/mcp/mcpregistry"
	"github.com/johnjallday/ori-agent/internal/mcphttp"
	"github.com/johnjallday/ori-agent/internal/meetingprep"
	"github.com/johnjallday/ori-agent/internal/memoryhttp"
	"github.com/johnjallday/ori-agent/internal/modelcategoryhttp"
	"github.com/johnjallday/ori-agent/internal/notehttp"
	"github.com/johnjallday/ori-agent/internal/observe"
	"github.com/johnjallday/ori-agent/internal/onboarding"
	"github.com/johnjallday/ori-agent/internal/onboardinghttp"
	"github.com/johnjallday/ori-agent/internal/orchestration"
	"github.com/johnjallday/ori-agent/internal/orchestrationhttp"
	"github.com/johnjallday/ori-agent/internal/pathselection"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/personalassistanthttp"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/personalhqhttp"
	"github.com/johnjallday/ori-agent/internal/platform"
	"github.com/johnjallday/ori-agent/internal/pluginhttp"
	"github.com/johnjallday/ori-agent/internal/privateservices"
	"github.com/johnjallday/ori-agent/internal/progression"
	"github.com/johnjallday/ori-agent/internal/progressionhttp"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projectstaffing"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/reviewhttp"
	"github.com/johnjallday/ori-agent/internal/runtimecapability"
	"github.com/johnjallday/ori-agent/internal/runtimecapabilityhttp"
	"github.com/johnjallday/ori-agent/internal/samplelibrary"
	"github.com/johnjallday/ori-agent/internal/samplelibraryhttp"
	"github.com/johnjallday/ori-agent/internal/savedlinkshttp"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/sessionfiles"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/settingshttp"
	"github.com/johnjallday/ori-agent/internal/settingsreset"
	"github.com/johnjallday/ori-agent/internal/setupjourney"
	"github.com/johnjallday/ori-agent/internal/setupjourneyhttp"
	"github.com/johnjallday/ori-agent/internal/setupwizard"
	"github.com/johnjallday/ori-agent/internal/setupwizardhttp"
	"github.com/johnjallday/ori-agent/internal/skills"
	"github.com/johnjallday/ori-agent/internal/skillshttp"
	"github.com/johnjallday/ori-agent/internal/speechhttp"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/trigger"
	"github.com/johnjallday/ori-agent/internal/triggerhttp"
	"github.com/johnjallday/ori-agent/internal/updatemanager"
	"github.com/johnjallday/ori-agent/internal/usagehttp"
	"github.com/johnjallday/ori-agent/internal/userhttp"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/vault"
	"github.com/johnjallday/ori-agent/internal/vaulthttp"
	"github.com/johnjallday/ori-agent/internal/wakecoord"
	web "github.com/johnjallday/ori-agent/internal/web"
	"github.com/johnjallday/ori-agent/internal/workflowhttp"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacecapability"
	"github.com/johnjallday/ori-agent/internal/workspacecapabilityhttp"
	"github.com/johnjallday/ori-agent/internal/workspacecontinuity"
	"github.com/johnjallday/ori-agent/internal/workspacemap"
	"github.com/johnjallday/ori-agent/internal/workspacemaphttp"
	"github.com/johnjallday/ori-agent/internal/workspaceplan"
	"github.com/johnjallday/ori-agent/internal/workspacepolicy"
	"github.com/johnjallday/ori-agent/internal/workspacerun"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
	"github.com/johnjallday/ori-agent/internal/workspacesurfacehttp"
	"github.com/johnjallday/ori-agent/internal/workspaceupdates"
)

func (b *ServerBuilder) newObserve() *observe.Service {
	if b.vaultStore == nil || b.personalHQService == nil {
		return nil
	}
	home := &homeAssistantHQAdapter{service: b.personalHQService, provider: b.userProvider}
	service := observe.New(b.sessionStore.DB().DB, b.vaultStore, home.CurrentHQWorkspaceID)
	service.Memory = observeMemory{b}
	return service
}

// ServerBuilder builds a Server instance through a series of initialization phases.
// It provides a structured, testable way to construct a server with all its dependencies.
//
// # Initialization Phase Groups
//
// The server initialization is organized into logical phase groups:
//
//	GROUP 1: CORE (Phases 1-4)
//	  - Configuration, Registry, Client Factory, LLM Factory
//	  - These are foundational and have no dependencies
//
//	GROUP 2: STORAGE (Phases 5-6)
//	  - Storage, Activity Logger
//	  - Depends on: Configuration
//
//	GROUP 3: SERVICES (Phases 7-16)
//	  - Health, Location, Updates, Templates, Onboarding, Cost, MCP
//	  - Depends on: Core, Storage
//
//	GROUP 4: HANDLERS (Phase 17)
//	  - HTTP Handlers for all API endpoints
//	  - Depends on: Core, Storage, Services
//
//	GROUP 5: ORCHESTRATION (Phases 18-23)
//	  - Workspace, Events, Tasks, Orchestration, Templates
//	  - Depends on: Handlers, Services
//
//	GROUP 6: FINALIZATION (Phases 24-25)
//	  - Domain Facades
//	  - Depends on: All previous phases
//
// # Usage
//
//	builder, err := NewServerBuilder()
//	if err != nil {
//	    return nil, err
//	}
//	server, err := builder.Build()
//
// # Testing
//
// Use With* methods to inject mock dependencies:
//
//	builder.WithStore(mockStore).WithLLMFactory(mockFactory)
type ServerBuilder struct {
	server      *Server
	resetWork   *resetstate.WorkGate
	resetLease  *resetstate.Lease
	resetPolicy settingsreset.StartupPolicy

	// Instance-local constructor seam: boundary regressions can fail before
	// credentials/providers without ever running the broad production builder.
	configurationPhase func() error

	// Set by the test fixture only. Every build otherwise pins this program's
	// own image for the Time Machine reader, and a test binary builds hundreds
	// of servers. See backuprecovery.ServiceOptions.NoTimeMachine.
	withoutTimeMachineReader bool

	desktopOpener platform.DesktopOpener

	// Internal fields populated during initialization
	clientFactory         *client.Factory
	llmFactory            *llm.Factory
	st                    store.Store
	agentStorePath        string
	configManager         *config.Manager
	privateServicesClient privateservices.Client
	templateRenderer      *web.TemplateRenderer
	updateMgr             *updatemanager.Manager
	workspaceStore        workspace.Store
	workspaceFileStore    *workspace.FileStore
	workspaceAllowlist    *workspace.Allowlist

	// continuityLocal is this installation's continuity attachment/receipt
	// store; nil without a database. continuityWorker prepares checkpoints.
	continuityLocal  *workspacecontinuity.LocalStore
	continuityWorker *continuityprep.Worker

	groupRequirements  *grouprequirements.Service
	pathSelectionStore *pathselection.Store
	runtimeResolver    *workspace.AgentRuntimeResolver
	taskHandler        *workspace.LLMTaskHandler
	// emailReadiness evaluates the deterministic mailbox-connection state. It is
	// built in Phase 18 (needs the workspace + vault stores) but consumed in
	// Phase 21 by the orchestration task handler, so it is stashed here rather
	// than captured at wiring time.
	emailReadiness *emailReadinessEvaluator
	// mailboxInvalidator drops cached mailbox reads for an account whose
	// credential changed or was removed, so a disconnect takes effect
	// immediately rather than at the next cache expiry (FR 75).
	mailboxInvalidator accountInvalidator
	// mailboxLinker attaches a connected account to a workspace. It is built in
	// Phase 18 and consumed by the Email Ops setup quest in Phase 22.6.
	mailboxLinker *mailboxLinkerService
	// emailTriage sorts a linked inbox into "Needs you", FYI, and ignorable.
	emailTriage *emailtriage.Service
	// homeUpgradeSlot lets the plugin replacement guard (Phase 17) consult the
	// Home package upgrade service built in Phase 22.6.
	homeUpgradeSlot *homeUpgradeSlot
	// homeUpgrades reviews, commits and recovers Home package upgrades.
	homeUpgrades *homeupgrade.Service
	// gmailSink is the connection's credential sink, stashed so the credential
	// lifecycle can be attached once the workspace store exists (Phase 18).
	gmailSink                *gmailCredentialSink
	orchestrationTaskHandler *workspace.LLMTaskHandler
	runBackedTaskHandler     workspace.TaskHandler
	taskExecutor             *workspace.TaskExecutor
	stepExecutor             *workspace.StepExecutor
	taskScheduler            *workspace.TaskScheduler
	assistantReflectionModel workspace.AssistantReflectionModel
	macWakeService           *macwake.Service
	resetWakeStore           *wakecoord.Store
	eventBus                 *workspace.EventBus
	notificationService      *workspace.NotificationService
	directorySyncManager     *workspace.DirectorySyncManager
	workspaceOrchestrator    *workspace.Orchestrator
	costTracker              *llm.CostTracker
	mcpRegistry              *mcp.Registry
	mcpCatalogStore          *mcpregistry.Store
	mcpConfigManager         *mcp.ConfigManager
	macCalendarHost          *maccalendar.Host
	macCalendarConnections   *connections.MacCalendarStore
	calendarOpsHandler       *calendarhttp.Handler
	contactsHandler          *beeperhttp.Handler
	briefContacts            *briefcontacts.Service
	meetingPrepStore         *meetingprep.SQLiteStore
	locationManager          *location.Manager
	onboardingMgr            *onboarding.Manager
	userStore                userprofile.UserStore
	userProvider             userprofile.UserProvider
	gateway                  *gateway.Service
	evolutionService         *evolution.Service

	// Handlers
	activityLogger         *agenthttp.ActivityLogger
	settingsHandler        *settingshttp.Handler
	chatHandler            *chathttp.Handler
	utilityToolRegistry    *chathttp.UtilityToolRegistry
	onboardingHandler      *onboardinghttp.Handler
	deviceHandler          *devicehttp.Handler
	orchestrationHandler   *orchestrationhttp.Handler
	autoTaskHandler        *orchestrationhttp.AutoTaskHandler
	workspaceHandler       *workspace.HTTPHandler
	usageHandler           *usagehttp.Handler
	mcpHandler             *mcphttp.Handler
	pluginHandler          *pluginhttp.Handler
	locationHandler        *locationhttp.Handler
	workflowHandler        *workflowhttp.Handler
	modelCategoryStore     store.ModelCategoryStore
	modelCategoryHandler   *modelcategoryhttp.Handler
	autoCategorizeHandler  *modelcategoryhttp.AutoCategorizeHandler
	resetHandler           *settingshttp.ResetHandler
	resetPlanner           *settingsreset.Planner
	autoConfigHandler      *agenthttp.AutoConfigHandler
	smartOnboardingHandler *onboardinghttp.SmartOnboardingHandler
	speechHandler          *speechhttp.Handler

	// Session management
	sessionStore        session.HybridStore
	sessionHandler      *sessionhttp.Handler
	autoClassifyHandler *sessionhttp.AutoClassifyHandler
	smartInputHandler   *sessionhttp.SmartInputHandler

	// Note generation
	noteHandler *notehttp.Handler

	// Onboarding progression (quest log)
	progressionEngine  *progression.Engine
	progressionHandler *progressionhttp.Handler
	// progressionNow is the quest engine's clock, which says what week the
	// weekly quests are in. Nil is time.Now; tests set it before Build.
	progressionNow func() time.Time
	// weeklyFarms keeps, briefly, what Review a Farm's results read about the
	// person's Farms (weekly_farms.go).
	weeklyFarms weeklyFarms
	// finishedTickets keeps the count Finish 10 tickets shows, and
	// milestoneEarned what each reached milestone paid (milestones.go).
	// milestonesArmed is set once the startup passes have run: only then does
	// a milestone the server observes get reached, and paid.
	finishedTickets         finishedTickets
	milestoneEarned         milestoneEarned
	milestonesArmed         atomic.Bool
	learningMissions        *learningmissions.Service
	learningMissionsHandler *learningMissionHandler
	savedLinksHandler       *savedlinkshttp.Handler

	// Session files management
	sessionFilesStore   *sessionfiles.Store
	sessionFilesWatcher *filewatcher.Watcher
	sessionFilesHandler *fileshttp.Handler

	// Review system
	reviewHandler      *reviewhttp.Handler
	evolutionHandler   *evolutionhttp.Handler
	vaultHandler       *vaulthttp.Handler
	connectionsHandler *connectionshttp.Handler
	githubHandler      *githubhttp.Handler
	connStore          *connections.Store
	consentLog         *connections.ConsentLog

	// emailSetupHandler serves the "Set up email" card; vaultKeyring keeps the
	// vault Ori unlocks by itself so mail logins survive a restart.
	emailSetupHandler *emailsetuphttp.Handler
	vaultKeyring      *vault.Keyring

	// External agents (Claude Code, Codex)
	externalAgentsCache   *externalagents.Cache
	externalAgentsHandler *externalagentshttp.Handler

	// CLI agent adapter (delegatable CLI agents)
	cliAgentRegistry *cliagent.CLIAgentRegistry
	cliAgentExecutor *cliagent.MicroStepExecutor
	cliAgentLogger   *cliagent.EventLogger
	cliAgentHandler  *cliagenthttp.Handler

	// Workspace Runs harness
	workspaceRunStore     workspacerun.Store
	workspaceRunService   *workspacerun.Service
	workspaceRunHandler   *workspacerun.Handler
	workspaceRunExecutors *workspacerun.ExecutorRegistry

	// Workspace Planning Workflow — durable Plans, review, approval, and the
	// materialization of approved work into existing Tasks and Runs.
	workspacePlanStore        workspaceplan.Store
	workspacePlanService      *workspaceplan.Service
	workspacePlanHandler      *workspaceplan.Handler
	workspacePlanMaterializer *workspaceplan.Materializer
	workspacePlanExecutor     *workspaceplan.Executor
	// workspacePlanSlots arbitrates which plan executes in a workspace. It
	// sits above the task executor and leaves standalone task scheduling
	// entirely alone (FR-100, FR-106).
	workspacePlanSlots *workspaceplan.SlotCoordinator
	// workspacePlanAuto drives approved automatic plans. Its loops outlive the
	// requests that start them, so the server stops it during shutdown.
	workspacePlanAuto *workspaceplan.AutoRunner
	// workspacePlanPolicy resolves a workspace's effective planning policy and
	// what its folder can actually enforce.
	workspacePlanPolicy *workspacepolicy.Resolver
	// multiAgentOrchestrator is retained so wiring tests can assert the plan
	// drafter was attached.
	multiAgentOrchestrator *orchestration.Orchestrator
	// workspaceRunBridge adapts Tasks onto Runs. Plan execution dispatches
	// through it so plan work produces ordinary Run records.
	workspaceRunBridge *workspacerun.TaskRunBridge

	// Skills (local + external)
	skillsManager *skills.Manager
	skillsHandler *skillshttp.Handler

	// Action Center — cross-workspace mission opportunity triage.
	actionCenterHandler *actioncenterhttp.Handler

	// Event triggers — webhooks + file-watch that fire missions/tasks.
	missionBridge  *workspacerun.MissionBridge
	triggerService *trigger.Service
	triggerHandler *triggerhttp.Handler

	// User profile API
	userHandler *userhttp.Handler

	// Personal Assistant relationship/read projection.
	personalAssistantStore     *personalassistant.SQLiteStore
	personalAssistantService   *personalassistant.Service
	personalAssistantHire      *personalassistant.HireCoordinator
	personalAssistantHQSetup   *personalassistant.HQSetupCoordinator
	personalAssistantMemory    *personalassistant.MemoryService
	personalAssistantKnowledge *personalassistant.KnowledgeContextReader
	personalAssistantLearning  *personalassistant.KnowledgeLearningService
	// externalMemoryRunner syncs other agents' memory into the read-only
	// mirror only the personal assistant reads.
	externalMemoryRunner  *externalmemory.Runner
	externalMemoryHandler *externalmemoryhttp.Handler
	// personalAssistantFolderDigest is "show me a folder": chooser, scan,
	// offers, and decisions over the HQ sidecar.
	personalAssistantFolderDigest *personalassistant.FolderDigestService
	// folderAgentService is "Hire an agent for <folder>": the anchored
	// workspace, its agent, the walk, the report and Set it up.
	folderAgentService           *folderagent.Service
	lookModels                   lookModelHolds
	folderAgentHandler           *folderagenthttp.Handler
	personalAssistantSecondBrain *personalassistant.SecondBrainService
	// folderSetupHost plans and runs the digest's one-card setups; its short
	// plan cache is dropped when a build installs a plugin a plan depends on.
	folderSetupHost *folderSetupHost
	// workspaceBuildStore holds "Build with your assistant" sessions over the
	// same HQ sidecar directory.
	workspaceBuildStore *personalassistant.WorkspaceBuildStore
	// linkObserver reads what an attached link says about itself; the build
	// pane and the assistant's composer share it.
	linkObserver             *linkcontext.Observer
	personalAssignment       *personalassistant.AssignmentService
	personalAssistantHandler *personalassistanthttp.Handler
	setupJourneyStore        *setupjourney.SQLiteStore
	// integrationReleases resolves the latest reviewed integration release for
	// both the guided setup and the Plugins page update check.
	integrationReleases setupjourney.IntegrationReleaseResolver
	// Plan previews read the canonical integration prerequisite directly; the
	// journey Read API can create/reconcile inert runs and is not observational.
	reviewedIntegrationReader setupjourney.CanonicalReader
	setupJourneyService       *setupjourney.Service
	setupJourneyHandler       *setupjourneyhttp.Handler
	// assistantStaffing is the one staffing seam (review → commit) and
	// projectStaffing decides how a project's roles share the Home's assistant.
	assistantStaffing *setupjourney.AssistantStaffingAdapter
	projectStaffing   *projectstaffing.Service
	// sheetFillCall calls an app plugin's filler (set with the plugins' surface
	// lifecycle; nil until then).
	sheetFillCall projectlibrary.FillCaller
	// libraryManagerRunner is the Home Manager's bounded turns after a scan.
	libraryManagerRunner *projectlibrary.ManagerRunner
	recentProjectsRead   projectlibrary.RecentReader
	sampleLibraryService *samplelibrary.Service
	sampleLibraryHandler *samplelibraryhttp.Handler

	// personalAssistantToday is kept so progression can observe the first
	// Daily Brief the user is shown (starter missions Mission 04).
	personalAssistantToday *personalassistant.TodayService

	// Personal HQ designation and onboarding state
	personalHQService *personalhq.Service
	personalHQHandler *personalhqhttp.Handler

	// vaultStore is created during initializeHandlers (Phase 17) but the
	// store-dependent mailbox runtime built on it must be wired after the
	// workspace store exists (Phase 18), so it is stashed here for
	// wireMailboxRuntime to consume.
	vaultStore *vault.Store

	// mailboxAccess gates the read-only Personal HQ mail tools; nil until the
	// vault system initializes it (internal/server/mailbox_access.go).
	mailboxAccess *mailboxAccess

	// dailyBriefMailbox feeds grounded email attention into the Daily Brief; nil
	// until the vault system initializes it (internal/server/dailybrief_mailbox.go).
	dailyBriefMailbox dailybrief.MailboxSource

	// mailDrafter creates local reply proposals for the mail_draft_reply tool;
	// nil until the vault system initializes it.
	mailDrafter chathttp.MailDrafter

	// downloadEmail sends a reviewed new email from Downloads through Personal
	// HQ's account. Built with the broker, before the workspace handler exists,
	// and handed to it where its inbox model is.
	downloadEmail workspace.DownloadEmail

	// followUpService is the structured follow-up domain service.
	followUpService *followup.Service

	// characterHandler serves the read-only curated character catalog.
	characterHandler *characterhttp.Handler
	// oriGuideHandler serves the setup-and-navigation guide. Built with the
	// other handlers; its workspace store is attached in the later phase that
	// creates it.
	oriGuideHandler *agenthttp.GuideHandler

	// Daily Brief configuration, generation, and scheduling
	dailyBriefService     *dailybrief.Service
	dailyBriefHandler     *dailybriefhttp.Handler
	workspaceUpdates      *workspaceupdates.Service
	backupRecoveryService *backuprecovery.Service
	backupRecoveryHandler *backuprecoveryhttp.Handler
	dailyBriefScheduler   *dailybrief.Scheduler

	// Shared blueprint Setup Wizard: one lifecycle service over a compiled
	// adapter registry, plus its workspace-scoped HTTP handler. The registry is
	// held so each domain can register its adapter as it is wired.
	setupWizardService          *setupwizard.Service
	setupWizardRegistry         *setupwizard.Registry
	setupWizardHandler          *setupwizardhttp.Handler
	blueprintIntakeService      *blueprintintake.SourceService
	blueprintIntakeWorkflow     *blueprintintake.Service
	blueprintIntakeHandler      *blueprintintakehttp.Handler
	blueprintReintakeService    *blueprintintake.ReintakeService
	blueprintReintake           *blueprintintake.ReintakeAutomation
	blueprintIntakeSetupAdapter *blueprintintakewizard.SetupAdapter

	// Generalized blueprint runtime requirements: one compiled adapter registry,
	// one canonical workspace service, one HTTP surface, and the composite gate
	// consulted before task execution.
	runtimeCapabilityRegistry *runtimecapability.Registry
	runtimeCapabilityService  *runtimecapability.Service
	runtimeCapabilityHandler  *runtimecapabilityhttp.Handler
	taskCapabilityGate        *workspace.CompositeTaskCapabilityGate

	// Built-in Workspace Capabilities: the compiled allowlist, the install
	// lifecycle service over it, and its workspace-scoped HTTP handler. The
	// registry is held so each capability can bind its runtime as it is wired.
	workspaceCapabilityRegistry *workspacecapability.Registry
	workspaceCapabilityService  *workspacecapability.Service
	workspaceCapabilityHandler  *workspacecapabilityhttp.Handler

	// Generic plugin-contributed Workspace Surfaces. The registry owns inert
	// descriptors and trusted bindings; one handler serves every plugin.
	workspaceSurfaceRegistry *workspacesurface.Registry
	workspaceSurfaceServices *workspacesurface.ServiceManager
	workspaceSurfaceHandler  *workspacesurfacehttp.Handler

	// Coordinate-based Workspace Map: the current user's layout storage, the
	// ownership/lifecycle service over it, and its HTTP handler. Kept entirely
	// separate from the per-workspace CanvasLayout (retired canvas data, kept as
	// stored fields only; #292 FR-5, FR-104).
	workspaceMapStore   *workspacemap.SQLiteStore
	workspaceMapService *workspacemap.Service
	workspaceMapHandler *workspacemaphttp.Handler

	// Coordinate-based Agent Map: the same shape as the Workspace Map above, for
	// the roster's spatial view. It draws no districts, so it needs no
	// descendant resolver and no group tables (agents-page-ux FR-61).
	agentMapStore   *agentmap.SQLiteStore
	agentMapService *agentmap.Service
	agentMapHandler *agentmaphttp.Handler

	// City Economy: the ledger both balances are summed from, the service that
	// owns the earning and pricing rules, and its HTTP handler. All three stay
	// nil when the feature flag is off, which is exactly the state every caller
	// already treats as "the economy does nothing".
	economyStore   *economy.SQLiteStore
	economyService *economy.Service
	economyHandler *economyhttp.Handler

	// Map activity (task-run show): the tracker turns bus events into the
	// Home map's live activity feed, and its handler serves the snapshot and
	// the stream. Both stay nil when the database or the bus is missing; the
	// handler then answers 404 like the flag-off state.
	mapActivityTracker *mapactivity.Tracker
	mapActivityHandler *mapactivityhttp.Handler

	// scriptedTaskHandler replaces the model-backed task runner when the
	// dev-only ORI_DEV_SCRIPTED_TASK_RUNS=1 is set. Nil otherwise.
	scriptedTaskHandler *workspace.ScriptedTaskHandler
}

// NewServerBuilder creates a new ServerBuilder instance with an empty Server.
func NewServerBuilder() (*ServerBuilder, error) {
	return NewServerBuilderWithResetLease(nil)
}

// NewServerBuilderWithResetLease retains the host's gate across runtime rebuilds.
// Build validates the lease and activated roots before constructors. A nil lease
// preserves alternate-host behavior, with destructive reset still unavailable.
func NewServerBuilderWithResetLease(lease *resetstate.Lease) (*ServerBuilder, error) {
	desktopOpener := platform.NativeDesktopOpener{}
	resetWork := lease.WorkGate()
	if resetWork == nil {
		resetWork = &resetstate.WorkGate{}
	}
	resetPolicy, err := settingsreset.ReadStartupPolicy(lease)
	if err != nil {
		return nil, err
	}
	return &ServerBuilder{
		desktopOpener: desktopOpener,
		resetWork:     resetWork,
		resetLease:    lease,
		resetPolicy:   resetPolicy,
		server: &Server{
			Core:          &CoreSystemFacade{},
			Storage:       &StorageSystemFacade{},
			Workflow:      &WorkflowSystemFacade{},
			Integration:   &IntegrationSystemFacade{},
			UI:            &UISystemFacade{},
			Handlers:      &HandlerFacade{},
			desktopOpener: desktopOpener,
			resetWork:     resetWork,
			resetLease:    lease,
		},
	}, nil
}

// Build executes all initialization phases in order and returns the fully constructed Server.
// Returns an error if any phase fails. See ServerBuilder documentation for phase groups.
func (b *ServerBuilder) Build() (*Server, error) {
	release, err := enterResetRuntime(b.resetLease, b.resetWork)
	if err != nil {
		return nil, err
	}
	constructed := false
	defer func() {
		if !constructed && b.backupRecoveryService != nil {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			_ = b.backupRecoveryService.Close(ctx)
			cancel()
		}
		if !constructed && b.resetLease != nil {
			// Earlier phases may already own writers/children. A failed build
			// cannot be treated as a clean, freely retryable runtime boundary.
			b.resetLease.MarkUncertain()
		}
		release()
	}()

	verbose := os.Getenv("ORI_VERBOSE") == "true"

	// ═══════════════════════════════════════════════════════════════════════════
	// GROUP 1: CORE - Foundational components with no dependencies
	// ═══════════════════════════════════════════════════════════════════════════

	configure := b.initializeConfiguration
	if b.configurationPhase != nil {
		configure = b.configurationPhase
	}
	if err := configure(); err != nil { // Phase 1
		return nil, fmt.Errorf("configuration phase failed: %w", err)
	}
	b.initializeClientFactory()                      // Phase 3 (deprecated)
	if err := b.initializeLLMFactory(); err != nil { // Phase 4
		return nil, fmt.Errorf("LLM factory phase failed: %w", err)
	}
	b.initializeGateway() // Phase 4.1

	// ═══════════════════════════════════════════════════════════════════════════
	// GROUP 2: STORAGE - Persistence layer (depends on: Core)
	// ═══════════════════════════════════════════════════════════════════════════

	if err := b.initializeStorage(); err != nil { // Phase 5
		return nil, fmt.Errorf("storage phase failed: %w", err)
	}
	b.initializeActivityLogger() // Phase 6

	// ═══════════════════════════════════════════════════════════════════════════
	// GROUP 3: SERVICES - Business logic layer (depends on: Core, Storage)
	// ═══════════════════════════════════════════════════════════════════════════

	b.initializeLocationManager()                          // Phase 8
	b.initializeUpdateManager()                            // Phase 10
	if err := b.initializeTemplateRenderer(); err != nil { // Phase 13
		return nil, fmt.Errorf("template renderer phase failed: %w", err)
	}
	b.initializeOnboardingManager() // Phase 14
	b.initializeCostTracker()       // Phase 15
	b.initializeMCP()               // Phase 16

	// ═══════════════════════════════════════════════════════════════════════════
	// GROUP 4: HANDLERS - HTTP API layer (depends on: Core, Storage, Services)
	// ═══════════════════════════════════════════════════════════════════════════

	b.initializeHandlers()    // Phase 17
	b.initializeMCPRegistry() // Phase 17.1 — wire MCP browser registry store

	// ═══════════════════════════════════════════════════════════════════════════
	// GROUP 5: ORCHESTRATION - Multi-agent coordination (depends on: Handlers)
	// ═══════════════════════════════════════════════════════════════════════════

	if err := b.initializeWorkspaceStore(); err != nil { // Phase 18
		return nil, fmt.Errorf("workspace store phase failed: %w", err)
	}
	// An existing profile's workspaces may still name Ori's retired assistant
	// as their lead; take that dangling entry off their rosters.
	detachRetiredAssistantFromRosters(b.st, b.workspaceStore)
	// Managers left behind by deletes made before they went to the Trash
	// with their workspace: tidied once, on this start.
	b.tidyLeftoverManagers()
	b.initializeEventSystem()                           // Phase 19
	b.wireMapActivity()                                 // Phase 19.1 — the map's live activity feed needs the bus
	b.initializeTaskExecution()                         // Phase 20
	if err := b.initializeOrchestration(); err != nil { // Phase 21
		return nil, fmt.Errorf("orchestration phase failed: %w", err)
	}
	b.initializeLearningMissions()      // Recipe, reviewed Ticket start and local learning owner
	b.initializeSavedLinks()            // Save to Ori: the owner's local link library
	b.initializeWorkspaceOrchestrator() // Phase 22
	b.wireCalendarOpsPrepTaskExecutor() // Phase 22.1 — Calendar Ops meeting-prep needs the orchestrator
	b.initializeMissionBridge()         // Phase 22.5 — wire mission cadence → run lifecycle
	b.initializeDailyBrief()            // Phase 22.6 — wire personal hq daily brief storage/scheduling/synthesis
	b.initializeExternalMemory()        // Phase 22.65 — read-only mirror of other agents' memory (personal assistant only)
	b.initializeWorkspaceRules()        // Phase 22.655 — the record of the rules each workspace's owner approved
	b.initializeMemoryContextFiles()    // Phase 22.66 — workspace memory as AGENTS.md/CLAUDE.md/GEMINI.md for the user's own CLIs
	b.completeProgressionWiring()       // Phase 22.7 — progression hooks + backfill that need the assistant, journeys, and brief
	b.initializeTemplateManager()       // Phase 23

	// ═══════════════════════════════════════════════════════════════════════════
	// GROUP 6: FINALIZATION - Wire everything together (depends on: All)
	// ═══════════════════════════════════════════════════════════════════════════

	b.createDomainFacades() // Phase 25
	b.initializeResetCoordinator()
	// Retired setup operations and Craft reservations are historical records,
	// never authorization to resume work or change the balance at startup.

	// Log success
	if !verbose {
		logger.Info("Server initialized successfully", logger.Fields{})
	}

	b.initializeFileSearch()
	b.initializeWorkspaceApps()
	constructed = true
	return b.server, nil
}

// createDomainFacades organizes dependencies into domain-specific facades
func (b *ServerBuilder) createDomainFacades() {
	// Core System Facade
	b.server.Core = NewCoreSystemFacade(
		b.clientFactory,
		b.llmFactory,
		b.configManager,
		b.costTracker,
		b.gateway,
	)

	// Storage System Facade
	b.server.Storage = NewStorageSystemFacade(
		b.st,
		b.agentStorePath,
		b.workspaceStore,
		b.sessionStore,
		b.userStore,
		b.userProvider,
		b.onboardingMgr,
		b.locationManager,
		b.personalAssistantService,
		b.personalAssistantMemory,
		b.personalHQService,
	)
	// Assigned after the constructor because this phase REPLACES the facade
	// object, and the agent map is built two phases earlier. Setting the field
	// on the old facade in wireAgentMap looked correct and was silently
	// discarded here — the agent handler then read a nil store and a rename
	// dropped the agent's saved tile.
	b.server.Storage.AgentMapPositions = b.agentMapStore
	b.server.Storage.PersonalAssistantKnowledge = b.personalAssistantKnowledge
	b.server.Storage.PersonalAssistantToday = b.personalAssistantToday
	b.server.Storage.PersonalHQFollowUps = b.followUpService
	b.server.Storage.PersonalAssistantSecondBrain = b.personalAssistantSecondBrain
	b.server.Storage.AssistantOperations = b.assistantOperationStore()
	if b.personalAssistantFolderDigest != nil {
		observations := personalassistant.NewFolderObservationService(b.personalAssistantFolderDigest)
		b.server.Storage.PersonalAssistantFolderObservations = observations
		// A workspace build's Set it up runs Home's setup journey as a review of
		// its own: the build vouches for that review and hears how its run ended.
		if b.sessionHandler != nil {
			observations.ConfigureBuildReviews(b.sessionHandler.WorkspaceBuildReviewAuthority())
			b.personalAssistantFolderDigest.AddSetupObserver(b.sessionHandler.WorkspaceBuildSetupSettled)
		}
	}
	if b.projectStaffing != nil {
		b.server.Storage.AgentEditCarrier = carriedEdits{service: b.projectStaffing}
	}

	// Workflow System Facade
	b.server.Workflow = NewWorkflowSystemFacade(
		b.taskExecutor,
		b.stepExecutor,
		b.taskScheduler,
		b.eventBus,
		b.notificationService,
		b.directorySyncManager,
		b.workspaceOrchestrator,
	)
	// Trigger service shares the workflow facade's lifecycle (started during
	// mission-bridge init; stopped on Shutdown).
	b.server.Workflow.chatExecutor = b.taskHandler
	b.server.Workflow.TriggerService = b.triggerService
	b.server.Workflow.DailyBriefScheduler = b.dailyBriefScheduler
	b.server.Workflow.MapActivityTracker = b.mapActivityTracker
	b.server.workspaceUpdates = b.workspaceUpdates
	b.server.backupRecoveryService = b.backupRecoveryService
	b.server.blueprintReintake = b.blueprintReintake

	// Integration System Facade
	b.server.Integration = NewIntegrationSystemFacade(
		b.mcpRegistry,
		b.mcpConfigManager,
		b.updateMgr,
		b.privateServicesClient,
	)

	// UI System Facade
	b.server.UI = NewUISystemFacade(
		b.templateRenderer,
	)

	// Handler Facade. Built as a named-field literal rather than a positional
	// constructor: with ~37 same-shaped handler fields, a swapped pair of
	// arguments compiles fine but wires the wrong handler — named fields make
	// that mistake impossible, and late-built handlers (CLI agents, plugin,
	// triggers, ...) attach in the same place as everything else.
	handlers := &HandlerFacade{
		ActivityLogger:        b.activityLogger,
		Settings:              b.settingsHandler,
		Chat:                  b.chatHandler,
		Onboarding:            b.onboardingHandler,
		Device:                b.deviceHandler,
		Orchestration:         b.orchestrationHandler,
		AutoTask:              b.autoTaskHandler,
		Workspace:             b.workspaceHandler,
		Usage:                 b.usageHandler,
		MCP:                   b.mcpHandler,
		CalendarOps:           b.calendarOpsHandler,
		Contacts:              b.contactsHandler,
		Location:              b.locationHandler,
		Workflow:              b.workflowHandler,
		ModelCategory:         b.modelCategoryHandler,
		AutoCategorize:        b.autoCategorizeHandler,
		Reset:                 b.resetHandler,
		AutoConfig:            b.autoConfigHandler,
		SmartOnboarding:       b.smartOnboardingHandler,
		Speech:                b.speechHandler,
		Session:               b.sessionHandler,
		AutoClassify:          b.autoClassifyHandler,
		SmartInput:            b.smartInputHandler,
		Note:                  b.noteHandler,
		Progression:           b.progressionHandler,
		LearningMissions:      b.learningMissionsHandler,
		SavedLinks:            b.savedLinksHandler,
		SessionFiles:          b.sessionFilesHandler,
		Review:                b.reviewHandler,
		Evolution:             b.evolutionHandler,
		Vault:                 b.vaultHandler,
		Observe:               b.newObserve(),
		Connections:           b.connectionsHandler,
		EmailSetup:            b.emailSetupHandler,
		GitHub:                b.githubHandler,
		ExternalAgents:        b.externalAgentsHandler,
		Skills:                b.skillsHandler,
		User:                  b.userHandler,
		PersonalAssistant:     b.personalAssistantHandler,
		FolderAgent:           b.folderAgentHandler,
		SetupJourney:          b.setupJourneyHandler,
		SampleLibrary:         b.sampleLibraryHandler,
		PersonalHQ:            b.personalHQHandler,
		DailyBrief:            b.dailyBriefHandler,
		Characters:            b.characterHandler,
		Economy:               b.economyHandler,
		MapActivity:           b.mapActivityHandler,
		OriGuide:              b.oriGuideHandler,
		BackupRecovery:        b.backupRecoveryHandler,
		WorkspaceCapabilities: b.workspaceCapabilityHandler,
		WorkspaceSurfaces:     b.workspaceSurfaceHandler,
		WorkspaceMap:          b.workspaceMapHandler,
		AgentMap:              b.agentMapHandler,
		SetupWizard:           b.setupWizardHandler,
		BlueprintIntake:       b.blueprintIntakeHandler,
		RuntimeCapabilities:   b.runtimeCapabilityHandler,
		CLIAgents:             b.cliAgentHandler,
		CLIAgentRegistry:      b.cliAgentRegistry,
		WorkspaceRuns:         b.workspaceRunHandler,
		WorkspacePlans:        b.workspacePlanHandler,
		ActionCenter:          b.actionCenterHandler,
		Plugin:                b.pluginHandler,
		// initializeMissionBridge (which builds the trigger handler) runs
		// before this facade is rebuilt, so it must be attached here too.
		Triggers:       b.triggerHandler,
		ExternalMemory: b.externalMemoryHandler,
	}
	if b.workspaceFileStore != nil {
		handlers.WorkspaceMemory = memoryhttp.NewHandler(b.workspaceFileStore, b.workspaceFileStore)
		handlers.WorkspaceMemory.SetRuleReview(b.reviewWorkspaceRules, b.latestReviewLook)
		handlers.WorkspaceMemory.SetGlobalMemory(builderGlobalMemory{b: b})
		handlers.WorkspaceMemory.SetContextFiles(b.server.memoryContext)
		// An entry saved in the Memory station reaches Write to workspace
		// memory (quests-milestones); the engine is read when it happens.
		handlers.WorkspaceMemory.SetOnEntryAdded(b.memoryEntrySaved)
	}
	b.server.Handlers = handlers
	b.server.workspaceSurfaceServices = b.workspaceSurfaceServices
	b.server.workspaceFileStore = b.workspaceFileStore
	b.server.folderDigest = b.personalAssistantFolderDigest
	b.server.continuityWorker = b.continuityWorker
	b.server.setupJourneyStore = b.setupJourneyStore
	b.server.setupJourneys = b.setupJourneyService
	b.server.folderPaths = b.assistantFolderPaths()
	b.server.projectTemplateCatalog = templateRuntimeCatalog{
		capabilities: b.workspaceCapabilityRegistry,
		runtimes:     b.runtimeCapabilityRegistry,
	}
}

// WithLLMFactory supplies the factory used by Build without registering default
// providers into it. Passing nil restores default initialization.
func (b *ServerBuilder) WithLLMFactory(f *llm.Factory) *ServerBuilder {
	b.llmFactory = f
	if b.server.Core == nil {
		b.server.Core = &CoreSystemFacade{}
	}
	b.server.Core.LLMFactory = f
	return b
}

// WithConfigManager supplies an already configured manager; Build does not load
// the default settings file over it. Passing nil restores default initialization.
func (b *ServerBuilder) WithConfigManager(c *config.Manager) *ServerBuilder {
	b.configManager = c
	if b.server.Core == nil {
		b.server.Core = &CoreSystemFacade{}
	}
	b.server.Core.ConfigManager = c
	return b
}

// WithStore supplies the agent store used by Build instead of opening and seeding
// the default store. Passing nil restores default initialization.
func (b *ServerBuilder) WithStore(s store.Store) *ServerBuilder {
	b.st = s
	if b.server.Storage == nil {
		b.server.Storage = &StorageSystemFacade{}
	}
	b.server.Storage.AgentStore = s
	return b
}

// WithWorkspaceStore supplies the composed workspace store used by Build without
// adding production decorators. Folder-backed features use its FileStore
// capability when available. Passing nil restores default initialization.
func (b *ServerBuilder) WithWorkspaceStore(ws workspace.Store) *ServerBuilder {
	b.workspaceStore = ws
	if b.server.Storage == nil {
		b.server.Storage = &StorageSystemFacade{}
	}
	b.server.Storage.WorkspaceStore = ws
	return b
}

// WithDesktopOpener injects the boundary used for Finder/Explorer and default
// application launches. Automated tests use a no-op implementation so route
// probes cannot create real desktop side effects.
func (b *ServerBuilder) WithDesktopOpener(opener platform.DesktopOpener) *ServerBuilder {
	if opener == nil {
		return b
	}
	b.desktopOpener = opener
	b.server.desktopOpener = opener
	return b
}
