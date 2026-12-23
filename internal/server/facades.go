package server

import (
	"github.com/johnjallday/ori-agent/internal/actioncenterhttp"
	"github.com/johnjallday/ori-agent/internal/agent"
	agenthttp "github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/agentmap"
	"github.com/johnjallday/ori-agent/internal/agentmaphttp"
	"github.com/johnjallday/ori-agent/internal/assistantops"
	"github.com/johnjallday/ori-agent/internal/backuprecoveryhttp"
	"github.com/johnjallday/ori-agent/internal/beeperhttp"
	"github.com/johnjallday/ori-agent/internal/blueprintintakehttp"
	"github.com/johnjallday/ori-agent/internal/calendarhttp"
	"github.com/johnjallday/ori-agent/internal/characterhttp"
	"github.com/johnjallday/ori-agent/internal/chathttp"
	"github.com/johnjallday/ori-agent/internal/cliagent"
	"github.com/johnjallday/ori-agent/internal/cliagenthttp"
	"github.com/johnjallday/ori-agent/internal/client"
	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/connectionshttp"
	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/internal/dailybriefhttp"
	"github.com/johnjallday/ori-agent/internal/devicehttp"
	"github.com/johnjallday/ori-agent/internal/economyhttp"
	"github.com/johnjallday/ori-agent/internal/emailsetuphttp"
	"github.com/johnjallday/ori-agent/internal/evolutionhttp"
	"github.com/johnjallday/ori-agent/internal/externalagentshttp"
	"github.com/johnjallday/ori-agent/internal/externalmemoryhttp"
	"github.com/johnjallday/ori-agent/internal/fileshttp"
	"github.com/johnjallday/ori-agent/internal/folderagenthttp"
	"github.com/johnjallday/ori-agent/internal/followup"
	"github.com/johnjallday/ori-agent/internal/gateway"
	"github.com/johnjallday/ori-agent/internal/githubhttp"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/location"
	"github.com/johnjallday/ori-agent/internal/locationhttp"
	"github.com/johnjallday/ori-agent/internal/mapactivity"
	"github.com/johnjallday/ori-agent/internal/mapactivityhttp"
	"github.com/johnjallday/ori-agent/internal/mcp"
	"github.com/johnjallday/ori-agent/internal/mcphttp"
	"github.com/johnjallday/ori-agent/internal/memoryhttp"
	"github.com/johnjallday/ori-agent/internal/modelcategoryhttp"
	"github.com/johnjallday/ori-agent/internal/notehttp"
	"github.com/johnjallday/ori-agent/internal/observe"
	"github.com/johnjallday/ori-agent/internal/onboarding"
	"github.com/johnjallday/ori-agent/internal/onboardinghttp"
	"github.com/johnjallday/ori-agent/internal/orchestrationhttp"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/personalassistanthttp"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/personalhqhttp"
	"github.com/johnjallday/ori-agent/internal/pluginhttp"
	"github.com/johnjallday/ori-agent/internal/privateservices"
	"github.com/johnjallday/ori-agent/internal/progressionhttp"
	"github.com/johnjallday/ori-agent/internal/reviewhttp"
	"github.com/johnjallday/ori-agent/internal/runtimecapabilityhttp"
	"github.com/johnjallday/ori-agent/internal/samplelibraryhttp"
	"github.com/johnjallday/ori-agent/internal/savedlinkshttp"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/settingshttp"
	"github.com/johnjallday/ori-agent/internal/setupjourneyhttp"
	"github.com/johnjallday/ori-agent/internal/setupwizardhttp"
	"github.com/johnjallday/ori-agent/internal/skillshttp"
	"github.com/johnjallday/ori-agent/internal/speechhttp"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/trigger"
	"github.com/johnjallday/ori-agent/internal/triggerhttp"
	"github.com/johnjallday/ori-agent/internal/updatemanager"
	"github.com/johnjallday/ori-agent/internal/usagehttp"
	"github.com/johnjallday/ori-agent/internal/userhttp"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/vaulthttp"
	web "github.com/johnjallday/ori-agent/internal/web"
	"github.com/johnjallday/ori-agent/internal/workflowhttp"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacearrangement"
	"github.com/johnjallday/ori-agent/internal/workspacecapabilityhttp"
	"github.com/johnjallday/ori-agent/internal/workspacemaphttp"
	"github.com/johnjallday/ori-agent/internal/workspaceplan"
	"github.com/johnjallday/ori-agent/internal/workspacerun"
	"github.com/johnjallday/ori-agent/internal/workspacesurfacehttp"
)

// CoreSystemFacade manages core system dependencies (LLM, client factory, config)
type CoreSystemFacade struct {
	ClientFactory *client.Factory
	LLMFactory    *llm.Factory
	ConfigManager *config.Manager
	CostTracker   *llm.CostTracker
	Gateway       *gateway.Service
	// Share leases across every arrangement entry point, not per HTTP request.
	ArrangementPlanner *workspacearrangement.Planner
}

// StorageSystemFacade manages all storage and state dependencies
type StorageSystemFacade struct {
	AgentStore      store.Store
	AgentStorePath  string
	WorkspaceStore  workspace.Store
	SessionStore    session.HybridStore
	UserStore       userprofile.UserStore
	UserProvider    userprofile.UserProvider
	OnboardingMgr   *onboarding.Manager
	LocationManager *location.Manager
	// PersonalAssistant is the user-owned relationship/read service.
	PersonalAssistant       *personalassistant.Service
	PersonalAssistantMemory *personalassistant.MemoryService
	PersonalAssistantToday  *personalassistant.TodayService
	PersonalHQFollowUps     *followup.Service
	// PersonalAssistantKnowledge is the current, server-bound reviewed HQ context reader.
	PersonalAssistantKnowledge *personalassistant.KnowledgeContextReader
	// PersonalAssistantSecondBrain is the notes service the assistant's chat
	// uses to save a note to a second brain Ori set up.
	PersonalAssistantSecondBrain        *personalassistant.SecondBrainService
	PersonalAssistantFolderObservations *personalassistant.FolderObservationService
	// AssistantOperations stores what the hired assistant asked Ori to do in
	// the app ("Operate Ori"). Nil leaves operations unavailable.
	AssistantOperations assistantops.Store
	// PersonalHQ is the raw domain service (not the HTTP handler), so
	// non-HTTP callers like serveIndex's first-run classification can read
	// onboarding status directly.
	PersonalHQ *personalhq.Service
	// AgentMapPositions is the Agent Map's coordinate store, exposed here so
	// the agent CRUD handler can keep a tile's position in step with a delete
	// or a rename. It is the store rather than the service: the agent handler
	// has no business reading a layout, only maintaining one (FR-57, FR-58).
	AgentMapPositions *agentmap.SQLiteStore
	// AgentEditCarrier carries an edit of a shared agent into the project
	// copies a Home's standing consent tracks (D10). Nil when the setup journey
	// did not wire.
	AgentEditCarrier agenthttp.EditCarrier
}

// WorkflowSystemFacade manages workspace orchestration dependencies
type WorkflowSystemFacade struct {
	chatExecutor          *workspace.LLMTaskHandler
	TaskExecutor          *workspace.TaskExecutor
	StepExecutor          *workspace.StepExecutor
	TaskScheduler         *workspace.TaskScheduler
	EventBus              *workspace.EventBus
	NotificationService   *workspace.NotificationService
	DirectorySync         *workspace.DirectorySyncManager
	WorkspaceOrchestrator *workspace.Orchestrator
	// TriggerService owns event-trigger file watches; closed on Shutdown.
	// Assigned post-construction by the builder (not a constructor arg).
	TriggerService *trigger.Service
	// DailyBriefScheduler polls for due scheduled Daily Brief generations.
	// Assigned post-construction by the builder (not a constructor arg).
	DailyBriefScheduler *dailybrief.Scheduler
	// MapActivityTracker feeds the maps' activity stream from the bus.
	// Assigned post-construction by the builder (not a constructor arg).
	MapActivityTracker *mapactivity.Tracker
}

// IntegrationSystemFacade manages external integrations (MCP, updates)
type IntegrationSystemFacade struct {
	MCPRegistry      *mcp.Registry
	MCPConfigManager *mcp.ConfigManager
	UpdateManager    *updatemanager.Manager
	PrivateServices  privateservices.Client
}

// UISystemFacade manages UI rendering and web-related dependencies
type UISystemFacade struct {
	TemplateRenderer *web.TemplateRenderer
}

// HandlerFacade manages all HTTP handlers (API endpoints)
type HandlerFacade struct {
	ActivityLogger   *agenthttp.ActivityLogger
	Settings         *settingshttp.Handler
	Chat             *chathttp.Handler
	Onboarding       *onboardinghttp.Handler
	Device           *devicehttp.Handler
	Orchestration    *orchestrationhttp.Handler
	AutoTask         *orchestrationhttp.AutoTaskHandler
	Workspace        *workspace.HTTPHandler
	Usage            *usagehttp.Handler
	MCP              *mcphttp.Handler
	CalendarOps      *calendarhttp.Handler
	Contacts         *beeperhttp.Handler
	Plugin           *pluginhttp.Handler
	Location         *locationhttp.Handler
	Workflow         *workflowhttp.Handler
	ModelCategory    *modelcategoryhttp.Handler
	AutoCategorize   *modelcategoryhttp.AutoCategorizeHandler
	Reset            *settingshttp.ResetHandler
	AutoConfig       *agenthttp.AutoConfigHandler
	SmartOnboarding  *onboardinghttp.SmartOnboardingHandler
	Speech           *speechhttp.Handler
	Session          *sessionhttp.Handler
	AutoClassify     *sessionhttp.AutoClassifyHandler
	SmartInput       *sessionhttp.SmartInputHandler
	Note             *notehttp.Handler
	LearningMissions *learningMissionHandler
	SavedLinks       *savedlinkshttp.Handler
	Progression      *progressionhttp.Handler
	SessionFiles     *fileshttp.Handler
	Review           *reviewhttp.Handler
	Evolution        *evolutionhttp.Handler
	Vault            *vaulthttp.Handler
	Observe          *observe.Service
	Connections      *connectionshttp.Handler
	EmailSetup       *emailsetuphttp.Handler
	GitHub           *githubhttp.Handler
	ExternalAgents   *externalagentshttp.Handler
	Skills           *skillshttp.Handler
	CLIAgents        *cliagenthttp.Handler
	CLIAgentRegistry *cliagent.CLIAgentRegistry
	WorkspaceRuns    *workspacerun.Handler
	// WorkspacePlans serves the canonical Plan API. Plans are workspace
	// workflow state, so the handler lives beside Runs rather than inside the
	// Skills catalog (PRD section 6.1).
	WorkspacePlans  *workspaceplan.Handler
	ActionCenter    *actioncenterhttp.Handler
	Triggers        *triggerhttp.Handler
	WorkspaceMemory *memoryhttp.Handler
	// ExternalMemory serves the Profile page's Connected memory cards over the
	// read-only mirror of other agents' memory.
	ExternalMemory *externalmemoryhttp.Handler
	BackupRecovery *backuprecoveryhttp.Handler
	// WorkspaceCapabilities serves the built-in Workspace Capability catalog
	// and install lifecycle. One set of routes serves every capability; there
	// is no per-capability lifecycle API.
	WorkspaceCapabilities *workspacecapabilityhttp.Handler
	// WorkspaceSurfaces serves one generic catalog/frame/broker boundary for
	// every plugin-contributed surface.
	WorkspaceSurfaces *workspacesurfacehttp.Handler
	// WorkspaceMap serves the current user's coordinate-based Workspace Map
	// layout. It is deliberately not part of the workspace API surface: the
	// layout belongs to a user, not to a workspace, and must never be confused
	// with a single workspace's internal Canvas (#292 FR-4, FR-104).
	WorkspaceMap *workspacemaphttp.Handler
	// AgentMap serves the current user's coordinate-based Agent Map layout —
	// the roster's spatial view. Like WorkspaceMap it belongs to a user rather
	// than to the records it arranges, and it can change none of them
	// (agents-page-ux FR-50).
	AgentMap *agentmaphttp.Handler
	// SetupWizard serves the shared blueprint Setup Wizard for every
	// wizard-enabled workspace, whichever blueprint it came from.
	SetupWizard *setupwizardhttp.Handler
	// BlueprintIntake serves source collection and host-authored consent for
	// intake-enabled workspaces.
	BlueprintIntake *blueprintintakehttp.Handler
	// RuntimeCapabilities serves operating modes, durable/live status, exact
	// actions, verification, and capability-scoped grant delegation.
	RuntimeCapabilities *runtimecapabilityhttp.Handler
	User                *userhttp.Handler
	PersonalAssistant   *personalassistanthttp.Handler
	SetupJourney        *setupjourneyhttp.Handler
	SampleLibrary       *samplelibraryhttp.Handler
	// FolderAgent serves "Hire an agent for <folder>".
	FolderAgent *folderagenthttp.Handler
	PersonalHQ  *personalhqhttp.Handler
	DailyBrief  *dailybriefhttp.Handler
	// OriGuide serves the setup-and-navigation guide. It is deliberately a
	// separate handler from the Home work surface: its action type cannot
	// express a mutation and it holds no dependency capable of performing one.
	OriGuide *agenthttp.GuideHandler
	// Characters serves the read-only curated character catalog. It holds no
	// store and exposes no mutation route; identity assignment is validated by
	// the agent endpoints against the same catalog.
	Characters *characterhttp.Handler
	// Economy serves the City Economy: balances, Farms, harvest piles, and the
	// price of a cadence change. Like WorkspaceMap it belongs to the user rather
	// than to any one workspace, and it can change no task — it only prices one.
	Economy *economyhttp.Handler
	// MapActivity serves the task-run show's live activity feed: what is
	// running in every workspace right now, and the parcels waiting to be
	// opened. Like Economy it belongs to the user, not to one workspace.
	MapActivity *mapactivityhttp.Handler
}

// NewCoreSystemFacade creates a new core system facade
func NewCoreSystemFacade(
	clientFactory *client.Factory,
	llmFactory *llm.Factory,
	configManager *config.Manager,
	costTracker *llm.CostTracker,
	gw *gateway.Service,
) *CoreSystemFacade {
	return &CoreSystemFacade{
		ClientFactory:      clientFactory,
		LLMFactory:         llmFactory,
		ConfigManager:      configManager,
		CostTracker:        costTracker,
		Gateway:            gw,
		ArrangementPlanner: &workspacearrangement.Planner{},
	}
}

// NewStorageSystemFacade creates a new storage system facade
func NewStorageSystemFacade(
	agentStore store.Store,
	agentStorePath string,
	workspaceStore workspace.Store,
	sessionStore session.HybridStore,
	userStore userprofile.UserStore,
	userProvider userprofile.UserProvider,
	onboardingMgr *onboarding.Manager,
	locationManager *location.Manager,
	personalAssistant *personalassistant.Service,
	personalAssistantMemory *personalassistant.MemoryService,
	personalHQ *personalhq.Service,
) *StorageSystemFacade {
	return &StorageSystemFacade{
		AgentStore:              agentStore,
		AgentStorePath:          agentStorePath,
		WorkspaceStore:          workspaceStore,
		SessionStore:            sessionStore,
		UserStore:               userStore,
		UserProvider:            userProvider,
		OnboardingMgr:           onboardingMgr,
		LocationManager:         locationManager,
		PersonalAssistant:       personalAssistant,
		PersonalAssistantMemory: personalAssistantMemory,
		PersonalHQ:              personalHQ,
	}
}

// NewWorkflowSystemFacade creates a new workflow system facade
func NewWorkflowSystemFacade(
	taskExecutor *workspace.TaskExecutor,
	stepExecutor *workspace.StepExecutor,
	taskScheduler *workspace.TaskScheduler,
	eventBus *workspace.EventBus,
	notificationService *workspace.NotificationService,
	directorySync *workspace.DirectorySyncManager,
	workspaceOrchestrator *workspace.Orchestrator,
) *WorkflowSystemFacade {
	return &WorkflowSystemFacade{
		TaskExecutor:          taskExecutor,
		StepExecutor:          stepExecutor,
		TaskScheduler:         taskScheduler,
		EventBus:              eventBus,
		NotificationService:   notificationService,
		DirectorySync:         directorySync,
		WorkspaceOrchestrator: workspaceOrchestrator,
	}
}

// NewIntegrationSystemFacade creates a new integration system facade
func NewIntegrationSystemFacade(
	mcpRegistry *mcp.Registry,
	mcpConfigManager *mcp.ConfigManager,
	updateManager *updatemanager.Manager,
	privateServices privateservices.Client,
) *IntegrationSystemFacade {
	return &IntegrationSystemFacade{
		MCPRegistry:      mcpRegistry,
		MCPConfigManager: mcpConfigManager,
		UpdateManager:    updateManager,
		PrivateServices:  privateServices,
	}
}

// NewUISystemFacade creates a new UI system facade
func NewUISystemFacade(templateRenderer *web.TemplateRenderer) *UISystemFacade {
	return &UISystemFacade{
		TemplateRenderer: templateRenderer,
	}
}

// Start starts all workflow system background services
func (w *WorkflowSystemFacade) Start() {
	if w.TaskExecutor != nil {
		w.TaskExecutor.Start()
	}
	if w.StepExecutor != nil {
		w.StepExecutor.Start()
	}
	if w.TaskScheduler != nil {
		w.TaskScheduler.Start()
	}
	if w.DirectorySync != nil {
		w.DirectorySync.Start()
	}
	if w.DailyBriefScheduler != nil {
		w.DailyBriefScheduler.Start()
	}
	if w.MapActivityTracker != nil {
		w.MapActivityTracker.Start()
	}
}

// Shutdown gracefully shuts down all workflow system background services
func (w *WorkflowSystemFacade) Shutdown() {
	if w.DirectorySync != nil {
		w.DirectorySync.Stop()
	}
	if w.TaskExecutor != nil {
		w.TaskExecutor.Stop()
	}
	if w.StepExecutor != nil {
		w.StepExecutor.Stop()
	}
	if w.TaskScheduler != nil {
		w.TaskScheduler.Stop()
	}
	if w.DailyBriefScheduler != nil {
		w.DailyBriefScheduler.Stop()
	}
	if w.NotificationService != nil {
		w.NotificationService.Shutdown()
	}
	// Before the bus: stopping the tracker unsubscribes it and closes every
	// open activity stream, so the HTTP server's graceful shutdown is not held
	// open by browsers that are still watching the map.
	if w.MapActivityTracker != nil {
		w.MapActivityTracker.Stop()
	}
	if w.EventBus != nil {
		w.EventBus.Shutdown()
	}
	if w.TriggerService != nil {
		w.TriggerService.Close()
	}
}

// GetAgentByName retrieves an agent by name from the storage system
func (s *StorageSystemFacade) GetAgentByName(name string) (*agent.Agent, bool) {
	return s.AgentStore.GetAgent(name)
}

// ListAgents returns all agent names.
func (s *StorageSystemFacade) ListAgents() []string {
	return s.AgentStore.ListAgents()
}
