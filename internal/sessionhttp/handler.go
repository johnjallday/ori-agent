// Package sessionhttp provides HTTP handlers for session management.
package sessionhttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/grouprequirements"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projectstaffing"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/resourcecatalog"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacecapability"
	"github.com/johnjallday/ori-agent/internal/workspacepolicy"
	"github.com/johnjallday/ori-agent/internal/workspaceupdates"
)

// Handler handles session-related HTTP requests.
type Handler struct {
	musicAdviceModel MusicAdviceResolver
	musicProjectMu   sync.Mutex // confirm and replay in one turn, including scratch without staffing
	// linkedFolderSelections signs a song's row and a group's row for a move
	// in Files (home-songs-move). Optional: without it they offer none.
	linkedFolderSelections LinkedFolderSelections
	// linkedFolderMover moves the folders a picture names (home-songs-folders).
	// Optional: without it no folder moves from the Songs list.
	linkedFolderMover       LinkedFolderMover
	everydayMu              sync.Mutex // serialize quick setup, including manager reservation and replay
	everydayScans           everydayScans
	looks                   everydayLooks
	surveyHome              surveyFunc // nil is folderdigest.SurveyHome; tests hold it back
	folderNamesReader       func(ctx context.Context, owner string) (FolderNamesReader, bool)
	namesTurnLimit          time.Duration // 0 is everydayTurnLimit; tests shorten it
	teamTurnLimit           time.Duration // 0 is teamReadLimit; tests shorten it
	everydayAllowed         func(*http.Request, string) bool
	desktopReturn           func(context.Context, string, string) string
	folderManager           *folderagent.Service
	focusWrites             sync.Map // one focus change or invitation at a time per workspace
	journeyModels           func(context.Context) []folderagent.HireModel
	welcomePlanner          func(string, string) WelcomePlanner
	documentsPlanner        func(string, string) WelcomePlanner
	openGuideFolder         func(string) error
	projectPlanner          ProjectPlanner
	startProjectNote        func(string, *workspace.Ticket) bool
	folderSearch            *filesearch.Service
	folderSearchAllowed     func(*http.Request, string) bool
	guidedLookAllowed       func(*http.Request, string) bool
	hireLookAllowed         func(*http.Request) bool
	documentsWitness        func(string, time.Time) string
	hireConversationAllowed func(context.Context, string, string) bool
	// replyNoteModel is the conversation agent's model, for "Turn into a note".
	replyNoteModel ReplyNoteModel
	store          session.HybridStore
	workspaceStore *workspace.FileStore // optional folder-based workspace store
	// readingRulesFolders finds a Home's MEMORY.md for the rules a review
	// saves; nil uses workspaceStore (tests set it).
	readingRulesFolders workspace.FolderResolver
	// workspaceTaskStore is the primary (SyncStore-wrapped) workspace store used
	// for task mutations such as the entry-agent claim sweep. It must be the same
	// store orchestration reads from (SQLite primary + disk write-through), not
	// the raw folder store, or task changes won't be visible to task reads.
	collectionReview *projectlibrary.CollectionReviewService
	// songDetailsOff is told, once a Home's song-details switch has been turned
	// off and its stored facts cleared, which Home it was, so what was written
	// from those facts elsewhere goes with them.
	songDetailsOff func(homeID string)
	// folderSongsAsked says a folder fed into a Home holds or answered its own
	// offer to learn the songs, so the Home's lead does not ask as well
	// (lead-asks-to-learn): one question per Home.
	folderSongsAsked    func(ctx context.Context, homeID string) bool
	arrangementPlanning func(context.Context, projectlibrary.ArrangementPlanningRequest) (projectlibrary.ArrangementPlanningResult, error)
	// libraryReader starts a read the owner asked for (home-songs-habits).
	libraryReader                 func(context.Context, string, string) (projectlibrary.ProposalRun, error)
	libraryTagAsker               func(context.Context, projectlibrary.Scope, projectlibrary.TagAsk) (projectlibrary.TagAnswer, error)
	arrangementContext            func(context.Context, string, string) (projectlibrary.ArrangementPlanningContext, error)
	workspaceTaskStore            workspace.Store
	ticketRunActive               func(workspaceID, ticketID, runID string) bool
	ticketRunSucceeded            func(context.Context, string, string, string) bool
	assistantLibraryRoots         *projectlibrary.Roots // host native chooser; never accepts a browser path
	recentProjects                *projectlibrary.RecentProjects
	assistantLibraryOfferResolver projectlibrary.PortfolioRootResolver
	workspaceRootResolver         func() string
	templatesRootResolver         func() string // resolves the project templates library directory
	projectTemplateResolver       func(templateID, templatePath string) (projecttemplates.Template, error)
	groupRequirements             *grouprequirements.Service
	groupTemplateCatalog          GroupTemplateCatalog
	currentUserID                 func(context.Context) (string, error)
	templateCapabilityService     *workspacecapability.Service
	installedPluginLister         installedPluginLister
	assistantReflectionModel      workspace.AssistantReflectionModel
	assistantModelValidator       func(provider, model string) error
	assistantHomeRemoved          func(workspaceID string) error
	assistantReviewedStaffer      func(context.Context, string, string, string, string) error
	homePackageUpgrades           HomePackageUpgrades
	pluginUpdateSnapshot          func() plugin.UpdateSnapshot
	// homeProfileApps looks for installed applications when the owner asks the
	// Home profile card to detect. Nil uses the computer's Applications folders.
	homeProfileApps func() []folderdigest.InstalledApp
	// homeProfileFacts calls an installed project plugin's declared facts
	// operation. Nil means no plugin facts can be read.
	homeProfileFacts func(context.Context, plugin.InstalledPlugin, json.RawMessage) (json.RawMessage, error)
	// resourceCatalogCall calls a project plugin's declared catalog operation
	// (sources or inventory); resourceCatalogDataDir is where this computer's
	// grants live. The catalog service is built on first use from both and
	// the workspace store, which the builder wires later than the handler.
	resourceCatalogCall    func(context.Context, plugin.InstalledPlugin, string, json.RawMessage) (json.RawMessage, error)
	resourceCatalogDataDir string
	resourceCatalogsMu     sync.Mutex
	resourceCatalogs       *resourcecatalog.Service
	// resourceCatalogFolderCheck decides on a folder the owner adds to a
	// catalog. Nil means no folder can be added.
	resourceCatalogFolderCheck func(*http.Request, string) (string, string, error)
	// assistantRoleStaffer commits exactly the roles the user filled on an
	// assistant-program blueprint. Separate from assistantReviewedStaffer,
	// which staffs every required role: under the vacancy model a role the user
	// left empty must stay empty.
	assistantRoleStaffer func(context.Context, string, []RoleStaffingFill) error
	// assistantWorkspaceRoleStaffer serves one exact workspace-role PUT. It is
	// deliberately separate from the create-request batch callback above: the
	// route derives Home/project authority from its target, while final project
	// creation may commit several already-reviewed project roles together.
	assistantWorkspaceRoleStaffer func(context.Context, string, []RoleStaffingFill) error
	staffingSkillReader           StaffingSkillReader
	// projectStaffing decides how an opened library song's roles share the
	// Home's assistant; staffingModelReady says a new agent would have a model.
	projectStaffing    *projectstaffing.Service
	staffingModelReady func() bool
	// sharedAgentCreator creates the Home's shared assistant before any song
	// exists, for the Home's offer to add it (assistant-reads-projects FR16).
	sharedAgentCreator projectstaffing.SharedCreate
	adviceCreator      func(provider, model string) projectstaffing.SharedCreate
	adviceModel        AdviceModel
	// factsReadRunner runs the Home assistant's read turns.
	fillRunner *projectlibrary.FillRunner
	// staffingReceipts refuses a finish request_id reused for another song or
	// approval; staffingProviderOverride replaces the finish's installed
	// provider check in tests.
	staffingReceipts         staffingReceipts
	staffingProviderOverride func(projectlibrary.Scope, *workspace.Workspace, *workspace.Workspace) bool
	// selectFileOnly records File-only on an opened song's Setup Wizard.
	selectFileOnly func(context.Context, string) error
	// libraryOpenerOverride and projectTeamOverride replace the library's
	// reviewed creator and the installed-blueprint read in tests.
	libraryOpenerOverride libraryOpener
	projectTeamOverride   func(projectlibrary.Scope, *workspace.Workspace) (projectlibrary.ProjectTeam, bool)
	// assistantRoleUnstaffer clears one role. Clearing unbinds; it never
	// deletes an agent definition.
	assistantRoleUnstaffer assistantRoleUnstaffer
	agentStore             store.Store
	// agentNameFollowers carry the best-effort records keyed by an agent's
	// name (Agent Map position, activity log) when a manager is parked,
	// returned, or returned under a new name.
	agentNameFollowers []AgentNameFollower
	systemModelReader  SystemModelReader
	// hireDefaultModel saves a role Create's model as Ori's default model when
	// the dialog asked for one because none was set (SetHireDefaultModel).
	hireDefaultModel   func(provider, model, reasoningEffort string) error
	workspaceAllowlist *workspace.Allowlist
	eventBus           *workspace.EventBus // optional, for project.created events
	// applyTemplateTools binds a template's declared default tools onto a newly
	// created workspace (apply-if-present), returning the applied and skipped
	// names. Injected by the server, which holds the tool registries and binds
	// through the same store the binding endpoints read from.
	applyTemplateTools func(workspaceID string, tools projecttemplates.ToolDefaults) (applied, missing []string)
	// applyAgentTools binds a seeded template agent's per-agent tools after the
	// agent and workspace exist: skills are enabled on the agent (apply-if-
	// present); MCP servers — which have no per-agent scope — bind at the
	// workspace level. Injected by the server, which holds the skills manager.
	applyAgentTools      func(workspaceID, agentName string, tools projecttemplates.ToolDefaults) (applied, missing []string)
	installBundledSkills func(agentName string, bundled []projecttemplates.BundledSkill) error
	// templateSetupStarter starts a task through the same execution path as the
	// manual execute endpoint. Injected by the server (backed by the
	// orchestration task handler); used by the template-setup first-open
	// auto-start after the consumed marker is stamped.
	templateSetupStarter func(workspaceID, taskID string) error
	// firstTaskStopper stops a running folder first look and puts its task
	// back to Ready (Stop on the card).
	firstTaskStopper func(ctx context.Context, workspaceID, taskID string) error
	// firstTaskRecipeGate answers, for a first task seeded under a host recipe,
	// why it could not be run within that recipe's restriction right now ("" when
	// it could). Unset means no recipe can run here: such a task stays seeded and
	// is never started as an ordinary agent task.
	firstTaskRecipeGate func(task workspace.Task) string
	firstTaskExecutor   func(task workspace.Task) (*workspace.RecipeExecutor, string)
	firstTaskLinker     func(context.Context, string, string) error
	// firstTaskViewer reads a workspace's first task with what only the server
	// knows added (what it needs and can use right now). Unset, the handler's
	// own reading is served.
	firstTaskViewer func(ctx context.Context, workspaceID string) (personalassistant.FolderFirstTaskView, bool)

	// pathSelections resolves the opaque token Ori's native folder picker
	// issued. A create request may attach an existing project only through
	// it; a browser-supplied path is never accepted.
	pathSelections projectconnection.SelectionResolver

	// planningPolicy resolves a workspace's effective planning policy and what
	// its folder can actually enforce. Injected by the server; nil in a build
	// with no workspace store, where every filesystem-backed control correctly
	// reports itself unavailable rather than claiming enforcement.
	planningPolicy *workspacepolicy.Resolver

	// personalHQDesignator lets workspace import re-register an exported
	// workspace's Personal HQ marker with the authoritative service. Injected
	// by the server; nil in minimal handlers, where import simply skips
	// designation. See PersonalHQDesignator.
	personalHQDesignator  PersonalHQDesignator
	personalHQTrashLookup func(context.Context) (*personalhq.Status, error)

	// continuity holds the reviewed modern import's dependencies; nil keeps
	// modern folders reviewable but not importable.
	continuity                 *continuityImporter
	continuityStatus           ContinuityStatusProvider
	continuityAdmissionChanged func(workspaceID string)

	// workspaceBuild wires "Build with your assistant" sessions; nil leaves
	// the Create Workspace wizard manual everywhere.
	workspaceBuild *WorkspaceBuildDeps
	// Host bookkeeping at successful creation.
	// These are never invoked from import, status GETs or recovery replays.
	workspaceUpdates        *workspaceupdates.Service
	workspaceWelcomeCreated func(context.Context, string) error
	// buildReviews is the lease on the folder setups builds run: one setup
	// request at a time per build.
	buildReviews buildReviewGate
	// Serializes reviewed creation with ordinary creates naming the same build.
	// Durable claims remain the cross-restart identity; this is only admission.
	buildPreparationMu sync.Mutex
	managerCreationMu  sync.Mutex
	projectDiscoveryMu sync.Mutex // serialize explicit ignore/open decisions across tabs

	// rescanMu serializes disk reconciles so concurrent rescan requests
	// (e.g. several hub tabs loading at once) don't run overlapping filesystem
	// walks; lastRescanAt backs the cooldown for background-initiated rescans.
	rescanMu     sync.Mutex
	lastRescanAt time.Time
}

// PersonalHQDesignator is the narrow Personal HQ capability workspace import
// needs: designate a workspace as the user's Personal HQ when they do not
// already have a valid one. personalhq.Service satisfies it.
//
// Only Designate is exposed, on purpose. Replace, Clear, and the onboarding
// transitions stay out of reach of the import path so a folder carrying a
// personal_hq marker can never silently switch, drop, or complete onboarding
// for an existing HQ — the service answers ErrAlreadyDesignated instead, and
// import treats that as a non-destructive no-op (Issue #290, decision 1A).
type PersonalHQDesignator interface {
	Designate(ctx context.Context, userID, workspaceID string) (*personalhq.Status, error)
}

// SystemModelReader exposes the configured system model used as the default
// for workspace-created agents that do not declare a model of their own.
type SystemModelReader interface {
	GetSystemModel() (provider, model string)
	GetSystemReasoningEffort() string
}

// New creates a new session handler.
func New(store session.HybridStore) *Handler {
	return &Handler{store: store}
}

// SetWorkspaceStore sets the folder-based workspace store for enhanced workspace operations.
func (h *Handler) SetWorkspaceStore(ws *workspace.FileStore) {
	h.workspaceStore = ws
}

// SetWorkspaceTaskStore sets the primary workspace store used for task
// mutations (e.g. the entry-agent claim sweep). Pass the same SyncStore-wrapped
// store orchestration uses so claimed tasks are visible to task reads.
func (h *Handler) SetWorkspaceTaskStore(ws workspace.Store) {
	h.workspaceTaskStore = ws
}

// SetPlanningPolicyResolver attaches effective-planning-policy resolution.
func (h *Handler) SetPlanningPolicyResolver(resolver *workspacepolicy.Resolver) {
	h.planningPolicy = resolver
}

// SetWorkspaceRootResolver sets the resolver used to determine the default
// directory for newly created workspace folders.
func (h *Handler) SetWorkspaceRootResolver(fn func() string) {
	h.workspaceRootResolver = fn
}

// SetAgentStore sets the agent store used for workspace entry-agent provisioning.
func (h *Handler) SetAgentStore(agentStore store.Store) {
	h.agentStore = agentStore
}

// SetSystemModelReader sets the source for the configured system model.
func (h *Handler) SetSystemModelReader(reader SystemModelReader) {
	h.systemModelReader = reader
}

// SetTemplateToolApplier injects the function that binds a template's declared
// default tools (skills / MCP servers / plugins) onto a freshly created
// workspace. The server supplies it because the tool registries live there.
func (h *Handler) SetTemplateToolApplier(fn func(workspaceID string, tools projecttemplates.ToolDefaults) (applied, missing []string)) {
	h.applyTemplateTools = fn
}

// SetAgentToolApplier injects the function that binds a seeded template agent's
// per-agent tools (skills enabled on the agent; MCP servers on the workspace).
func (h *Handler) SetAgentToolApplier(fn func(workspaceID, agentName string, tools projecttemplates.ToolDefaults) (applied, missing []string)) {
	h.applyAgentTools = fn
}

func (h *Handler) SetBundledSkillInstaller(fn func(agentName string, bundled []projecttemplates.BundledSkill) error) {
	h.installBundledSkills = fn
}

// SetPersonalHQDesignator injects the Personal HQ designation capability used
// by workspace import to restore an exported workspace's personal_hq marker on
// this machine. The server supplies it because the profile store lives there.
// Optional and nil-safe: without it, imports behave exactly as they did before
// (the marker is dropped), so minimal handlers and tests never panic.
func (h *Handler) SetPersonalHQDesignator(designator PersonalHQDesignator) {
	if h == nil {
		return
	}
	h.personalHQDesignator = designator
}

// PersonalHQDesignatorWired reports whether the Personal HQ designation
// dependency has been injected. Used by build wiring tests to catch the
// regression where a production build leaves it nil and every reimported HQ
// silently lands as an ordinary workspace (Issue #290).
func (h *Handler) PersonalHQDesignatorWired() bool {
	return h != nil && h.personalHQDesignator != nil
}

// SetTemplatesRootResolver sets the resolver used to locate the project
// templates library directory.
func (h *Handler) SetTemplatesRootResolver(fn func() string) {
	h.templatesRootResolver = fn
}

// SetProjectTemplateResolver injects the trusted composed built-in/user/plugin
// blueprint catalog. Minimal/test handlers retain the legacy library resolver.
func (h *Handler) SetProjectTemplateResolver(fn func(templateID, templatePath string) (projecttemplates.Template, error)) {
	h.projectTemplateResolver = fn
}

// SetTrustedPathSelectionResolver injects the store behind the native folder
// picker's selection tokens. Without it, attaching an existing project is
// unavailable rather than falling back to a raw path.
func (h *Handler) SetTrustedPathSelectionResolver(resolver projectconnection.SelectionResolver) {
	h.pathSelections = resolver
}

// TrustedPathSelectionResolver returns the injected picker-token resolver, so
// build wiring tests can prove it is the same store the picker issues from.
func (h *Handler) TrustedPathSelectionResolver() projectconnection.SelectionResolver {
	if h == nil {
		return nil
	}
	return h.pathSelections
}

// SetGroupRequirementService wires the host-owned placement evaluator and the
// current-user resolver. Both are required for a policy-bearing template;
// missing ownership fails closed instead of falling back to "local".
func (h *Handler) SetGroupRequirementService(service *grouprequirements.Service, currentUserID func(context.Context) (string, error)) {
	h.groupRequirements = service
	h.currentUserID = currentUserID
}

// SetAssistantReflectionModel injects the structured, read-only model path used
// only by explicit/scheduled assistant reflection.
func (h *Handler) SetAssistantReflectionModel(model workspace.AssistantReflectionModel) {
	h.assistantReflectionModel = model
}

func (h *Handler) SetAssistantModelValidator(validate func(provider, model string) error) {
	h.assistantModelValidator = validate
}

// SetAssistantHomeRemoved coordinates capability-owned cleanup after the
// reviewed Home topology removal succeeds.
func (h *Handler) SetAssistantReviewedStaffer(staff func(context.Context, string, string, string, string) error) {
	h.assistantReviewedStaffer = staff
}

// RoleStaffingFill is one role the user chose to fill, as handed to the
// assistant role staffer. Mode is "create" or "assign".
type RoleStaffingFill struct {
	// Private evidence from an existing host review, never role-endpoint JSON.
	SourceWitness        string `json:"-"`
	CapabilityWitness    string `json:"-"`
	ChoiceDigest         string `json:"-"`
	PreviousChoiceDigest string `json:"-"`
	RoleID               string
	Mode                 string
	Name                 string
	Provider             string
	Model                string
	ReasoningEffort      string
	// Appearance is the validated face staged for a create; nil for an assign.
	Appearance *types.AgentAppearance
}

// SetAssistantRoleStaffer supplies the reviewed project-role batch callback
// used when a create request carries role_staffing for an Assistant Program.
func (h *Handler) SetAssistantRoleStaffer(staff func(context.Context, string, []RoleStaffingFill) error) {
	h.assistantRoleStaffer = staff
}

// SetAssistantWorkspaceRoleStaffer supplies the target-aware single-role
// callback used by PUT /api/workspaces/{workspaceID}/roles/{roleID}.
func (h *Handler) SetAssistantWorkspaceRoleStaffer(staff func(context.Context, string, []RoleStaffingFill) error) {
	h.assistantWorkspaceRoleStaffer = staff
}

// SetSharedProjectStaffing supplies the Home's standing-consent decisions used
// when a listed song is opened, and the model check that keeps a create from
// making an agent with nothing to run on.
func (h *Handler) SetSharedProjectStaffing(service *projectstaffing.Service, modelReady func() bool) {
	h.projectStaffing = service
	h.staffingModelReady = modelReady
}

// SetSharedAgentCreator supplies the create a Home's shared assistant gets when
// the owner accepts the Home's offer to add it before any song is opened.
func (h *Handler) SetSharedAgentCreator(create projectstaffing.SharedCreate) {
	h.sharedAgentCreator = create
}

// SetOpenedSongFileOnly supplies the File-only selection an opened song gets,
// so opening it asks no mode question (D5: it never grants live control).
func (h *Handler) SetOpenedSongFileOnly(selectFileOnly func(context.Context, string) error) {
	h.selectFileOnly = selectFileOnly
}

func (h *Handler) SetAssistantHomeRemoved(finalize func(workspaceID string) error) {
	h.assistantHomeRemoved = finalize
}

func (h *Handler) SetTemplateCapabilityService(service *workspacecapability.Service) {
	h.templateCapabilityService = service
}

// SetEventBus sets the workspace event bus used to publish project lifecycle
// events.
func (h *Handler) SetEventBus(bus *workspace.EventBus) {
	h.eventBus = bus
}

// SetTemplateSetupTaskStarter injects the function that starts a task through
// the manual-execution path, used by the template-setup first-open auto-start.
func (h *Handler) SetFolderFirstTaskLinker(fn func(context.Context, string, string) error) {
	h.firstTaskLinker = fn
}

func (h *Handler) SetFolderFirstTaskExecutor(fn func(workspace.Task) (*workspace.RecipeExecutor, string)) {
	h.firstTaskExecutor = fn
}

func (h *Handler) SetTemplateSetupTaskStarter(fn func(workspaceID, taskID string) error) {
	h.templateSetupStarter = fn
}

// SetFolderFirstTaskStopper injects the function that stops a running task
// and puts it back to Ready, used by Stop on a folder's first look.
func (h *Handler) SetFolderFirstTaskStopper(fn func(ctx context.Context, workspaceID, taskID string) error) {
	h.firstTaskStopper = fn
}

// SetFirstTaskRecipeGate injects the check a first task under a host recipe
// must pass before it is started: the reason it could not run now, or "".
func (h *Handler) SetFirstTaskRecipeGate(fn func(task workspace.Task) string) {
	h.firstTaskRecipeGate = fn
}

// SetFirstTaskViewer injects the server's fuller reading of a first task, so
// the workspace page is served the same view Home is.
func (h *Handler) SetFirstTaskViewer(fn func(ctx context.Context, workspaceID string) (personalassistant.FolderFirstTaskView, bool)) {
	h.firstTaskViewer = fn
}

// SetWorkspaceAllowlist sets the per-data-dir allowlist that gates which
// workspaces from the shared ~/Ori Workspaces/ tree are allowed to hydrate
// their agent snapshots into this data directory. When the workspace import
// endpoint succeeds it appends the imported IDs to this allowlist.
func (h *Handler) SetWorkspaceAllowlist(a *workspace.Allowlist) {
	h.workspaceAllowlist = a
}

// handleSessions routes requests to /api/sessions.
func (h *Handler) HandleSessions(w http.ResponseWriter, r *http.Request) {
	// Check if there's an ID in the path (e.g., /api/sessions/{id})
	path := strings.TrimPrefix(r.URL.Path, "/api/sessions")
	path = strings.TrimPrefix(path, "/")

	if path != "" && !strings.Contains(path, "/") {
		// This is a request for a specific session
		h.handleSession(w, r, path)
		return
	}

	if strings.HasSuffix(path, "/messages") {
		// This is a message request
		sessionID := strings.TrimSuffix(path, "/messages")
		h.handleMessages(w, r, sessionID)
		return
	}

	// Turn a reply into a note, step one (the agent organizes it):
	// /api/sessions/{id}/reply-notes/draft
	if sessionID, ok := strings.CutSuffix(path, "/reply-notes/draft"); ok && !strings.Contains(sessionID, "/") {
		h.handleReplyNoteDraft(w, r, sessionID)
		return
	}

	// Undo a reply's change to a note (conversation-note):
	// /api/sessions/{id}/reply-notes/undo
	if sessionID, ok := strings.CutSuffix(path, "/reply-notes/undo"); ok && !strings.Contains(sessionID, "/") {
		h.handleReplyNoteUndo(w, r, sessionID)
		return
	}

	// Add a reply to the conversation's note (conversation-note):
	// /api/sessions/{id}/reply-notes/add
	if sessionID, ok := strings.CutSuffix(path, "/reply-notes/add"); ok && !strings.Contains(sessionID, "/") {
		h.handleReplyNoteAdd(w, r, sessionID)
		return
	}

	// Turn a reply into a note, step two (save): /api/sessions/{id}/reply-notes
	if sessionID, ok := strings.CutSuffix(path, "/reply-notes"); ok && !strings.Contains(sessionID, "/") {
		h.handleReplyNotes(w, r, sessionID)
		return
	}

	// "Not now" on a reply's offer: /api/sessions/{id}/reply-offer/dismiss
	if sessionID, ok := strings.CutSuffix(path, "/reply-offer/dismiss"); ok && !strings.Contains(sessionID, "/") {
		h.handleReplyOfferDismiss(w, r, sessionID)
		return
	}

	// "Not now" on a suggested change to the Documents guide.
	if sessionID, ok := strings.CutSuffix(path, "/guide-update/decline"); ok && !strings.Contains(sessionID, "/") {
		h.handleGuideUpdateDecline(w, r, sessionID)
		return
	}

	// Handle collection-level requests
	switch r.Method {
	case http.MethodGet:
		h.listSessions(w, r)
	case http.MethodPost:
		h.createSession(w, r)
	default:
		_ = orihttp.RespondMethodNotAllowed(w)
	}
}

// handleSession handles requests for a specific session.
func (h *Handler) handleSession(w http.ResponseWriter, r *http.Request, id string) {
	switch r.Method {
	case http.MethodGet:
		h.getSession(w, r, id)
	case http.MethodPut:
		h.updateSession(w, r, id)
	case http.MethodPatch:
		h.updateSession(w, r, id)
	case http.MethodDelete:
		h.deleteSession(w, r, id)
	default:
		_ = orihttp.RespondMethodNotAllowed(w)
	}
}

// handleMessages handles requests for session messages.
func (h *Handler) handleMessages(w http.ResponseWriter, r *http.Request, sessionID string) {
	switch r.Method {
	case http.MethodGet:
		h.getMessages(w, r, sessionID)
	case http.MethodPost:
		h.addMessage(w, r, sessionID)
	default:
		_ = orihttp.RespondMethodNotAllowed(w)
	}
}

// createSession handles POST /api/sessions.
func (h *Handler) createSession(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Title     string   `json:"title,omitempty"`
		AgentName string   `json:"agent_name"`
		FolderID  string   `json:"folder_id,omitempty"`
		Tags      []string `json:"tags,omitempty"`
	}

	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	// Default title
	if req.Title == "" {
		req.Title = "New Session"
	}
	if _, err := h.requireWorkspace(r.Context(), req.FolderID); err != nil {
		switch {
		case errors.Is(err, session.ErrWorkspaceNotFound):
			_ = orihttp.RespondNotFound(w, "Workspace not found")
		default:
			_ = orihttp.RespondInternalError(w, "Failed to validate workspace")
		}
		return
	}

	if strings.TrimSpace(req.AgentName) == "" && strings.TrimSpace(req.FolderID) != "" {
		req.AgentName = h.defaultSessionAgentNameForWorkspace(r.Context(), req.FolderID)
	}
	if h.agentStore != nil {
		agentName := strings.TrimSpace(req.AgentName)
		if agentName != "" {
			if ag, ok := h.agentStore.GetAgent(agentName); ok && ag != nil && ag.Status == types.AgentStatusDisabled {
				_ = orihttp.RespondConflict(w, "Agent is disabled. Turn Enabled on before starting a new session.")
				return
			}
		}
	}

	sess := &session.Session{
		Title:     req.Title,
		AgentName: req.AgentName,
		FolderID:  req.FolderID,
		Tags:      req.Tags,
	}

	if err := h.store.CreateSession(r.Context(), sess); err != nil {
		logger.Error("Failed to create session", logger.Fields{"error": err})
		_ = orihttp.RespondInternalError(w, "Failed to create session")
		return
	}

	logger.Info("Session created", logger.Fields{"id": sess.ID, "agent": req.AgentName})

	_ = orihttp.RespondCreated(w, map[string]any{
		"success": true,
		"session": sess,
	})
}

// getSession handles GET /api/sessions/{id}.
func (h *Handler) getSession(w http.ResponseWriter, r *http.Request, id string) {
	sess, err := h.store.GetSession(r.Context(), id)
	if err == session.ErrSessionNotFound {
		_ = orihttp.RespondNotFound(w, "Session not found")
		return
	}
	if err != nil {
		logger.Error("Failed to get session", logger.Fields{"id": id, "error": err})
		_ = orihttp.RespondInternalError(w, "Failed to get session")
		return
	}

	orihttp.WriteJSON(w, h.sessionReplyView(r.Context(), sess))
}

// A folder move is an organizational operation, not consent to give an
// assistant another workspace's history. Check both sides, including moves
// through the unfiled list, before touching the cached session pointer.
func canMoveConversation(st session.HybridStore, from, to string) bool {
	if from == to {
		return true
	}
	adapter := session.NewWorkspaceStoreAdapter(st)
	for _, id := range []string{from, to} {
		if id == "" {
			continue
		}
		ws, err := adapter.Get(id)
		if err != nil || ws == nil || ws.SharedConversationScope() {
			return false
		}
	}
	return true
}

// updateSession handles PUT/PATCH /api/sessions/{id}.
func (h *Handler) updateSession(w http.ResponseWriter, r *http.Request, id string) {
	sess, err := h.store.GetSession(r.Context(), id)
	if err == session.ErrSessionNotFound {
		_ = orihttp.RespondNotFound(w, "Session not found")
		return
	}
	if err != nil {
		_ = orihttp.RespondInternalError(w, "Failed to get session")
		return
	}

	var req struct {
		Title     *string   `json:"title,omitempty"`
		FolderID  *string   `json:"folder_id,omitempty"`
		Tags      *[]string `json:"tags,omitempty"`
		AgentName *string   `json:"agent_name,omitempty"`
	}

	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	if req.FolderID != nil {
		if _, err := h.requireWorkspace(r.Context(), *req.FolderID); err != nil {
			switch {
			case errors.Is(err, session.ErrWorkspaceNotFound):
				_ = orihttp.RespondNotFound(w, "Workspace not found")
			default:
				_ = orihttp.RespondInternalError(w, "Failed to validate workspace")
			}
			return
		}
		if !canMoveConversation(h.store, sess.FolderID, *req.FolderID) {
			_ = orihttp.RespondConflict(w, "Keep this conversation in its original workspace. Start a new conversation there instead.")
			return
		}
		sess.FolderID = *req.FolderID
	}
	if req.Title != nil {
		sess.Title = *req.Title
	}
	if req.Tags != nil {
		sess.Tags = *req.Tags
	}
	if req.AgentName != nil && *req.AgentName != "" {
		sess.AgentName = *req.AgentName
	}

	if err := h.store.UpdateSession(r.Context(), sess); err != nil {
		logger.Error("Failed to update session", logger.Fields{"id": id, "error": err})
		_ = orihttp.RespondInternalError(w, "Failed to update session")
		return
	}

	logger.Info("Session updated", logger.Fields{"id": id})

	orihttp.WriteJSON(w, map[string]any{
		"success": true,
		"session": sess,
	})
}

// deleteSession handles DELETE /api/sessions/{id}.
func (h *Handler) deleteSession(w http.ResponseWriter, r *http.Request, id string) {
	err := h.store.DeleteSession(r.Context(), id)
	if err == session.ErrSessionNotFound {
		_ = orihttp.RespondNotFound(w, "Session not found")
		return
	}
	if err != nil {
		logger.Error("Failed to delete session", logger.Fields{"id": id, "error": err})
		_ = orihttp.RespondInternalError(w, "Failed to delete session")
		return
	}

	logger.Info("Session deleted", logger.Fields{"id": id})

	orihttp.RespondNoContent(w)
}

// listSessions handles GET /api/sessions.
func (h *Handler) listSessions(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()

	// Build filter
	filter := &session.SessionFilter{}

	if agent := query.Get("agent_name"); agent != "" {
		filter.AgentName = agent
	}

	if folderID := query.Get("folder_id"); folderID != "" {
		filter.FolderID = &folderID
	}

	if tags := query.Get("tags"); tags != "" {
		filter.Tags = strings.Split(tags, ",")
	}

	if anyTags := query.Get("any_tags"); anyTags != "" {
		filter.AnyTags = strings.Split(anyTags, ",")
	}

	// Parse date filters
	if createdAfter := query.Get("created_after"); createdAfter != "" {
		if t, err := time.Parse(time.RFC3339, createdAfter); err == nil {
			filter.CreatedAfter = &t
		}
	}
	if createdBefore := query.Get("created_before"); createdBefore != "" {
		if t, err := time.Parse(time.RFC3339, createdBefore); err == nil {
			filter.CreatedBefore = &t
		}
	}
	if updatedAfter := query.Get("updated_after"); updatedAfter != "" {
		if t, err := time.Parse(time.RFC3339, updatedAfter); err == nil {
			filter.UpdatedAfter = &t
		}
	}
	if updatedBefore := query.Get("updated_before"); updatedBefore != "" {
		if t, err := time.Parse(time.RFC3339, updatedBefore); err == nil {
			filter.UpdatedBefore = &t
		}
	}

	// Build list options
	opts := &session.ListOptions{
		Limit: 50,
		Sort:  session.SortByUpdatedDesc,
	}

	if limit := query.Get("limit"); limit != "" {
		if l, err := strconv.Atoi(limit); err == nil && l > 0 {
			opts.Limit = l
		}
	}

	if offset := query.Get("offset"); offset != "" {
		if o, err := strconv.Atoi(offset); err == nil && o >= 0 {
			opts.Offset = o
		}
	}

	if sort := query.Get("sort"); sort != "" {
		opts.Sort = session.SessionSort(sort)
	}

	// Check for search query
	searchQuery := query.Get("q")
	if searchQuery != "" {
		results, total, err := h.store.Search(r.Context(), searchQuery, filter, opts)
		if err != nil {
			logger.Error("Failed to search sessions", logger.Fields{"error": err})
			_ = orihttp.RespondInternalError(w, "Failed to search sessions")
			return
		}

		orihttp.WriteJSON(w, map[string]any{
			"sessions": results,
			"total":    total,
			"has_more": opts.Offset+len(results) < total,
		})
		return
	}

	// Normal list
	result, err := h.store.ListSessions(r.Context(), filter, opts)
	if err != nil {
		// Don't log context canceled errors - these are normal when requests are aborted
		if !errors.Is(err, context.Canceled) {
			logger.Error("Failed to list sessions", logger.Fields{"error": err})
		}
		_ = orihttp.RespondInternalError(w, "Failed to list sessions")
		return
	}

	orihttp.WriteJSON(w, result)
}

// getMessages handles GET /api/sessions/{id}/messages.
func (h *Handler) getMessages(w http.ResponseWriter, r *http.Request, sessionID string) {
	messages, err := h.store.GetMessages(r.Context(), sessionID)
	if err == session.ErrSessionNotFound {
		_ = orihttp.RespondNotFound(w, "Session not found")
		return
	}
	if err != nil {
		logger.Error("Failed to get messages", logger.Fields{"session_id": sessionID, "error": err})
		_ = orihttp.RespondInternalError(w, "Failed to get messages")
		return
	}

	orihttp.WriteJSON(w, map[string]any{
		"messages": messages,
		"count":    len(messages),
	})
}

// addMessage handles POST /api/sessions/{id}/messages.
func (h *Handler) addMessage(w http.ResponseWriter, r *http.Request, sessionID string) {
	var req struct {
		Role       session.MessageRole `json:"role"`
		Content    string              `json:"content"`
		Model      string              `json:"model,omitempty"`
		TokensUsed int                 `json:"tokens_used,omitempty"`
	}

	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	if req.Role == "" {
		_ = orihttp.RespondBadRequest(w, "role is required")
		return
	}
	if req.Content == "" {
		_ = orihttp.RespondBadRequest(w, "content is required")
		return
	}

	msg := &session.Message{
		Role:       req.Role,
		Content:    req.Content,
		Model:      req.Model,
		TokensUsed: req.TokensUsed,
	}

	if err := h.store.AddMessage(r.Context(), sessionID, msg); err != nil {
		if err == session.ErrSessionNotFound {
			_ = orihttp.RespondNotFound(w, "Session not found")
			return
		}
		logger.Error("Failed to add message", logger.Fields{"session_id": sessionID, "error": err})
		_ = orihttp.RespondInternalError(w, "Failed to add message")
		return
	}

	_ = orihttp.RespondCreated(w, map[string]any{
		"success": true,
		"message": msg,
	})
}

// HandleTags handles GET /api/tags for tag listing.
//
// The default response lists session tags only (the original behavior, kept
// byte-compatible for existing consumers). With ?scope=all it returns the
// unified app-wide pool with per-source usage counts.
func (h *Handler) HandleTags(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}

	if r.URL.Query().Get("scope") == "all" {
		tags, err := h.collectUnifiedTags(r.Context())
		if err != nil {
			if !errors.Is(err, context.Canceled) {
				logger.Error("Failed to get unified tags", logger.Fields{"error": err})
			}
			_ = orihttp.RespondInternalError(w, "Failed to get tags")
			return
		}
		orihttp.WriteJSON(w, map[string]any{
			"tags": tags,
		})
		return
	}

	tags, err := h.store.GetAllTags(r.Context())
	if err != nil {
		// Don't log context canceled errors - these are normal when requests are aborted
		if !errors.Is(err, context.Canceled) {
			logger.Error("Failed to get tags", logger.Fields{"error": err})
		}
		_ = orihttp.RespondInternalError(w, "Failed to get tags")
		return
	}

	orihttp.WriteJSON(w, map[string]any{
		"tags": tags,
	})
}

// HandleSessionTags handles PUT /api/sessions/{id}/tags for updating session tags.
func (h *Handler) HandleSessionTags(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}

	// Extract session ID from path
	path := strings.TrimPrefix(r.URL.Path, "/api/sessions/")
	sessionID := strings.TrimSuffix(path, "/tags")

	var req struct {
		Tags []string `json:"tags"`
	}

	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	if err := h.store.UpdateTags(r.Context(), sessionID, req.Tags); err != nil {
		if err == session.ErrSessionNotFound {
			_ = orihttp.RespondNotFound(w, "Session not found")
			return
		}
		logger.Error("Failed to update tags", logger.Fields{"session_id": sessionID, "error": err})
		_ = orihttp.RespondInternalError(w, "Failed to update tags")
		return
	}

	logger.Info("Session tags updated", logger.Fields{"id": sessionID, "tags": req.Tags})

	orihttp.WriteJSON(w, map[string]any{
		"success": true,
		"tags":    req.Tags,
	})
}

// GetCacheStats returns cache statistics for monitoring.
func (h *Handler) HandleCacheStats(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}

	stats := h.store.GetCacheStats()
	orihttp.WriteJSON(w, stats)
}

// HandleBulkDeleteSessions handles DELETE /api/sessions/bulk
// Deletes multiple sessions at once (cascades to delete all messages)
func (h *Handler) HandleBulkDeleteSessions(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}

	var req struct {
		SessionIDs []string `json:"session_ids"`
	}

	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	if len(req.SessionIDs) == 0 {
		_ = orihttp.RespondBadRequest(w, "session_ids is required")
		return
	}

	successCount := 0
	failedCount := 0
	var errors []string

	for _, sessionID := range req.SessionIDs {
		err := h.store.DeleteSession(r.Context(), sessionID)
		if err != nil {
			failedCount++
			errors = append(errors, sessionID+": "+err.Error())
			continue
		}
		successCount++
	}

	logger.Info("Bulk delete sessions completed", logger.Fields{
		"success_count": successCount,
		"failed_count":  failedCount,
	})

	orihttp.WriteJSON(w, map[string]any{
		"success":       true,
		"message":       "Bulk delete completed",
		"success_count": successCount,
		"failed_count":  failedCount,
		"errors":        errors,
	})
}
