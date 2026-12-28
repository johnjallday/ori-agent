package agenthttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/assistantcontext"
	"github.com/johnjallday/ori-agent/internal/assistantdiscovery"
	"github.com/johnjallday/ori-agent/internal/assistantops"
	"github.com/johnjallday/ori-agent/internal/awayreview"
	"github.com/johnjallday/ori-agent/internal/delegation"
	"github.com/johnjallday/ori-agent/internal/foldercontext"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/linkcontext"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspacearrangement"
)

const homeMaxToolRounds = 4

var errHomeModelNotConfigured = errors.New("system model is not configured")

// Home action types (PRD 4.5 / 5.1).
const (
	HomeActionNavigate          = "navigate"
	HomeActionOpenWorkspace     = "open_workspace"
	HomeActionOpenTask          = "open_task"
	HomeActionOpenSession       = "open_session"
	HomeActionCreateWorkspace   = "create_workspace"
	HomeActionCreateTask        = "create_task"
	HomeActionCreateBacklogItem = "create_backlog_item"
	HomeActionStartTask         = "start_task"
	HomeActionAssignAgent       = "assign_agent"
	HomeActionCreateAgent       = "create_agent"
	HomeActionRemoveAgent       = "remove_agent"
	HomeActionRemember          = "remember"
	HomeActionAskFollowup       = "ask_followup"
	// HomeActionBuildWorkspace opens "Build with your assistant" in the
	// browser. It is deliberately not a mutation: the server never executes it.
	HomeActionBuildWorkspace = "build_workspace"
	// HomeActionHireAgent is the assistant's offer to hire an agent for the
	// work a request described, drawn as the shared Hire card. It is never
	// executed through ConfirmedAction: the card's Hire and start is the
	// user's own POST /api/agents/hire.
	HomeActionHireAgent = "hire_agent"
	// HomeActionOpenSetupQuest opens a guided setup in the browser. Its
	// arguments name the quest by key (quest_id, source, plugin_id) and the
	// browser builds the link; it is not a mutation and the server never
	// executes it.
	HomeActionOpenSetupQuest = "open_setup_quest"
	// HomeActionBuildFromLink opens "Build with your assistant" with the
	// conversation's attached link attached to the build. The browser does it;
	// the server never executes it, and the host adds it, never the model.
	HomeActionBuildFromLink = "workspace_build_from_link"
)

// homeMutatingActionTypes are the only action types that change state and thus
// require confirmation before execution.
var homeMutatingActionTypes = map[string]bool{
	HomeActionCreateWorkspace:   true,
	HomeActionCreateTask:        true,
	HomeActionCreateBacklogItem: true,
	HomeActionStartTask:         true,
	HomeActionAssignAgent:       true,
	HomeActionCreateAgent:       true,
	HomeActionRemoveAgent:       true,
	HomeActionRemember:          true,
}

// HomeAction is a serializable next-step action descriptor returned to the
// frontend, which validates it before turning it into a button.
type HomeAction struct {
	ID                   string         `json:"id"`
	Type                 string         `json:"type"`
	Label                string         `json:"label"`
	Href                 string         `json:"href,omitempty"`
	WorkspaceID          string         `json:"workspace_id,omitempty"`
	TaskID               string         `json:"task_id,omitempty"`
	SessionID            string         `json:"session_id,omitempty"`
	RequiresConfirmation bool           `json:"requires_confirmation,omitempty"`
	ConfirmationSummary  string         `json:"confirmation_summary,omitempty"`
	Arguments            map[string]any `json:"arguments,omitempty"`
}

// HomeActionConfirmation describes a pending mutation awaiting the user's
// explicit confirmation (PRD 4.6 / FR #25).
type HomeActionConfirmation struct {
	ActionID   string         `json:"action_id"`
	ActionType string         `json:"action_type"`
	Summary    string         `json:"summary"`
	Arguments  map[string]any `json:"arguments,omitempty"`
}

// HomeAssistantAskRequest is the body for POST /api/home-assistant/ask.
type HomeAssistantAskRequest struct {
	scanService     *awayreview.Service
	scanOwner       string
	resume          *hqCheckpoint              // process-local continuation, never accepted from JSON
	Prompt          string                     `json:"prompt"`
	Intent          string                     `json:"intent"`
	Context         *HomeAssistantRouteContext `json:"context,omitempty"`
	DateWindow      string                     `json:"date_window,omitempty"`
	ConfirmedAction *HomeAction                `json:"confirmed_action,omitempty"`
	// Conversation asks for the turn to be part of a hired-assistant
	// conversation. Its ID is opaque; the server derives the owner.
	Conversation  *HomeAssistantConversationRef    `json:"conversation,omitempty"`
	FolderContext *HomeAssistantFolderRef          `json:"folder_context,omitempty"`
	Arrangement   *HomeAssistantArrangementRequest `json:"arrangement,omitempty"`
	// LinkContext names a link the composer attached; the server holds what it
	// observed and the turn uses that, never anything the browser sends.
	LinkContext *HomeAssistantLinkRef `json:"link_context,omitempty"`
	// Draft names the saved draft the conversation is working on, so the turn
	// sees its current text. It is read, never written, by a turn.
	Draft *HomeAssistantDraftRef `json:"draft,omitempty"`
	// Supplied only by the user's exact lookup-review submission, never tools.
	ResearchApproval *assistantdiscovery.Review `json:"research_approval,omitempty"`
	// Operation names the asking tab and whether it chose to watch. It scopes
	// command delivery for an operation this turn may request; it grants nothing.
	Operation      *HomeAssistantOperationRef `json:"operation,omitempty"`
	TodaySelection *assistantTodaySelection   `json:"today_selection,omitempty"`
}

// HomeAssistantAskResponse is the response for POST /api/home-assistant/ask.
type HomeAssistantIdentity struct {
	DisplayName string `json:"display_name"`
	Role        string `json:"role"`
	State       string `json:"state"`
}

type HomeAssistantAskResponse struct {
	ScanRequest          *awayreview.ScanCard          `json:"scan_request,omitempty"`
	Project              *session.ProjectCard          `json:"project,omitempty"`
	Delegation           *delegation.Offer             `json:"delegation,omitempty"`
	ServerReads          []session.ServerRead          `json:"server_reads,omitempty"`
	WriteCard            *session.WriteCard            `json:"write_card,omitempty"`
	WorkspaceContext     *assistantcontext.Attribution `json:"workspace_context,omitempty"`
	Response             string                        `json:"response"`
	Intent               string                        `json:"intent"`
	Identity             *HomeAssistantIdentity        `json:"identity,omitempty"`
	SnapshotMeta         *HomeSnapshotMeta             `json:"snapshot_meta,omitempty"`
	Actions              []HomeAction                  `json:"actions,omitempty"`
	RequiresConfirmation bool                          `json:"requires_confirmation,omitempty"`
	Confirmation         *HomeActionConfirmation       `json:"confirmation,omitempty"`
	// Conversation is set only for a hired-assistant conversation turn.
	Conversation          *HomeAssistantConversationState         `json:"conversation,omitempty"`
	FolderContext         *PersonalAssistantFolderState           `json:"folder_context,omitempty"`
	Arrangement           *HomeAssistantArrangementSummary        `json:"arrangement,omitempty"`
	ArrangementError      *ArrangementFailure                     `json:"arrangement_error,omitempty"`
	LinkContext           *PersonalAssistantLinkState             `json:"link_context,omitempty"`
	FolderSetupSuggestion *PersonalAssistantFolderSetupSuggestion `json:"folder_setup_suggestion,omitempty"`
	// FolderReviewContext is the canonical review summary given to the model for
	// this turn: description only, with no offer ID, digest or control.
	FolderReviewContext   *personalAssistantReviewContext `json:"folder_review_context,omitempty"`
	FolderReviewElsewhere *reviewElsewhere                `json:"folder_review_elsewhere,omitempty"`
	// FolderProposal is the card for a folder the user's message pointed at by
	// its path. Nothing in the folder was read, and the card is not stored.
	FolderProposal *HomeFolderProposal `json:"folder_proposal,omitempty"`
	// ModelUnavailable marks a turn that got no model answer, so the browser
	// can keep the user's text instead of treating the reply as an answer.
	ModelUnavailable bool `json:"model_unavailable,omitempty"`
	// Safe failure category only; never raw provider errors or private output.
	FailureReason string `json:"failure_reason,omitempty"`
	// FolderStructure is the group Ori proposed for the attached collection,
	// carried on a turn the model could not answer so the card stays with its
	// controls. Path-free, like the attach response's.
	FolderStructure *personalassistant.FolderStructure `json:"folder_structure,omitempty"`
	// DraftReview opens the save-to-backlog review for a typed "save this
	// draft" request. Nothing has been written when it is set.
	DraftReview *PersonalAssistantDraftReview `json:"draft_review,omitempty"`
	// DraftContext reports whether the saved draft the request named was read
	// for this turn.
	DraftContext *HomeAssistantDraftContext `json:"draft_context,omitempty"`
	// MemoryReview opens the editable fact review for a typed "remember…"
	// request. Nothing has been written when it is set.
	MemoryReview          *PersonalAssistantMemoryReview `json:"memory_review,omitempty"`
	ResearchReview        *assistantdiscovery.Review     `json:"research_review,omitempty"`
	ResearchContext       *HomeAssistantRouteContext     `json:"research_context,omitempty"`
	ResearchFolderContext *HomeAssistantFolderRef        `json:"research_folder_context,omitempty"`
	ResearchResult        *assistantdiscovery.Result     `json:"research_result,omitempty"`
	ResearchCapability    *AssistantResearchCapability   `json:"research_capability,omitempty"`
	// Operation is an operation this stored turn requested, as the asking tab
	// may see it. It reports a request, never that a page changed.
	Operation *assistantops.Snapshot `json:"operation,omitempty"`
	// OperationError says why a requested operation was not recorded, so the
	// drawer never shows a pending step that does not exist.
	OperationError string `json:"operation_error,omitempty"`
	// OperationCapability is set on a panel turn so the drawer can offer or
	// explain the Watch control.
	OperationCapability *AssistantOperationCapability `json:"operation_capability,omitempty"`
	ReviewNext          *assistantReviewNext          `json:"review_next,omitempty"`
	Today               *assistantTodayAnswer         `json:"today,omitempty"`
	Snooze              *assistantSnoozeView          `json:"snooze,omitempty"`
}

// HomeActionMutator executes confirmed state-changing actions. The server wires a
// real implementation; a nil mutator degrades mutations gracefully.
type HomeActionMutator interface {
	CreateWorkspace(ctx context.Context, name, description string) (workspaceID, href string, err error)
	CreateTask(ctx context.Context, workspaceID, description string) (taskID, href string, err error)
	// CreateBacklogItem adds an uncommitted Backlog item (PRD workspace-backlog
	// FR23-25) — unlike CreateTask, it must not assign an agent or become
	// runnable until an explicit Promote to Ready action.
	CreateBacklogItem(ctx context.Context, workspaceID, description string) (itemID, href string, err error)
	StartTask(ctx context.Context, workspaceID, taskID string) (href string, err error)
	AssignAgent(ctx context.Context, workspaceID, agentName string) (href string, err error)
	CreateAgent(ctx context.Context, name, description string) (href string, err error)
	RemoveAgent(ctx context.Context, workspaceID, agentName string) (href string, err error)
}

type PersonalAssistantMemoryWriter interface {
	Remember(ctx context.Context, userID string, request personalassistant.RememberRequest) (*personalassistant.RememberResult, error)
}

type homeAskSystemModelReader interface {
	GetSystemModel() (provider, model string)
}

// HomeAskTrace is one home-harness telemetry record (FR #28).
type HomeAskTrace struct {
	Prompt        string
	Intent        string
	Window        string
	Outcome       string // answered | confirmation_required | mutation_executed | model_unavailable
	ActionCount   int
	ConfirmedType string
	Degraded      []string
}

type homeAskTraceEmitter interface {
	RecordAskOutcome(ctx context.Context, trace HomeAskTrace)
}

// HomeAssistantAskHandler owns the home harness: snapshot construction, the
// engineered system prompt, read-only tool registration, model execution, and
// response/action generation. POST /api/home-assistant/ask.
type HomeAssistantAskHandler struct {
	ChatScans     awayreview.ChatSource
	HQConnections HQConnectionBroker
	// Contacts finds the people the user talks to in Beeper; nil offers no
	// message tools.
	Contacts                 ContactsSource
	sayingHi                 sync.Mutex // held while a Say hi makes its card
	Sources                  HomeSnapshotSources
	LLMFactory               *llm.Factory
	SystemModel              homeAskSystemModelReader
	Mutator                  HomeActionMutator
	Trace                    homeAskTraceEmitter
	PersonalAssistantContext PersonalAssistantContextProvider
	PersonalAssistantMemory  PersonalAssistantMemoryWriter
	WorkspaceContext         *AssistantWorkspaceResolver
	// Notes is the canonical note store narrowed to two reads, for the panel's
	// brokered readers. Nil leaves note reading unsupported, and says so.
	Notes AssistantNoteReader
	// Discovery shares installed/catalog metadata owners. External tools are
	// not registered until the exact research-review broker is wired.
	Discovery AssistantDiscoveryReader
	// Ephemeral research offers belong to this handler, not saved history.
	ResearchReviews *assistantdiscovery.ReviewGate
	// Files resolves the host-owned folders of a workspace's readable files, for
	// the panel's file readers. Nil leaves file reading unsupported.
	Files AssistantFileSource
	// FolderPaths checks and holds a folder path written in the chat. Nil keeps
	// such a message an ordinary turn.
	FolderPaths FolderPaths
	CurrentUser interface {
		CurrentUserID(context.Context) (string, error)
	}
	// Conversations is the canonical session store behind hired-assistant
	// conversations; nil keeps every turn stateless.
	Conversations      PersonalAssistantConversationStore
	FolderObservations PersonalAssistantFolderObservations
	ChatFolders        ChatFolderReviews
	ChatFolderOwner    func(*http.Request) (string, bool)
	ArrangementPlanner *workspacearrangement.Planner
	FolderSetups       PersonalAssistantFolderSetups
	folderRequests     folderRequestGate
	// Links observes a link the composer attaches; nil leaves Add link off.
	Links     PersonalAssistantLinks
	linksOnce sync.Once
	heldLinks *linkcontext.HeldLinks
	// Drafts saves a reviewed conversation draft as one HQ Backlog Ticket; nil
	// leaves the save action unavailable.
	Drafts PersonalAssistantDraftSaver
	// HireProposals keeps the hires the assistant proposes in a conversation,
	// so a reload shows the same card and a decline is remembered; nil offers
	// no hire.
	HireProposals personalassistant.HireProposalStore
	Projects      session.ProjectOffers
	ProjectSetup  ProjectSetup
	ProposalHires personalassistant.HireRecordStore
	// Operations records what the assistant asked Ori to do in the app and what
	// the watching tab observed. Nil registers no operation tool and loads no
	// operating skill.
	Operations       *assistantops.Service
	Today            AssistantTodayReader
	snoozeRows       TodayFollowUpReader
	todayReviews     *todayReviewCache
	snoozeWriter     TodaySnoozeWriter
	enterSnoozeWrite func() (func(), error)
	UserID           string
	// WorkspaceBuildAvailable reports whether "Build with your assistant" can
	// take a create-workspace request; nil keeps the direct create.
	WorkspaceBuildAvailable func(ctx context.Context) bool
	// ExternalMemory searches the mirror of other agents' memory for the hired
	// assistant's memory_recall tool; nil offers no such tool.
	ExternalMemory ExternalMemoryRecaller
	// SecondBrainCapture offers second_brain_capture in the hired assistant's
	// conversation while the user has a second brain Ori set up.
	SecondBrainCapture SecondBrainCapturer
	now                func() time.Time
}

// NewHomeAssistantAskHandler builds the handler from its data sources.
func NewHomeAssistantAskHandler(sources HomeSnapshotSources, factory *llm.Factory, systemModel homeAskSystemModelReader) *HomeAssistantAskHandler {
	now := sources.Now
	if now == nil {
		now = time.Now
	}
	handler := &HomeAssistantAskHandler{Sources: sources, LLMFactory: factory, SystemModel: systemModel, now: now}
	handler.ResearchReviews = handler.NewResearchReviewGate()
	handler.ArrangementPlanner = &workspacearrangement.Planner{}
	return handler
}

// SetMutator wires the confirmed-action executor.
func (h *HomeAssistantAskHandler) SetMutator(m HomeActionMutator) { h.Mutator = m }

// SetTraceEmitter wires optional telemetry.
func (h *HomeAssistantAskHandler) SetTraceEmitter(t homeAskTraceEmitter) { h.Trace = t }

// SetPersonalAssistantContextProvider wires the canonical relationship context.
// A nil provider leaves the handler in its dependency-free fallback mode.
func (h *HomeAssistantAskHandler) SetPersonalAssistantContextProvider(provider PersonalAssistantContextProvider, userID string) {
	h.PersonalAssistantContext = provider
	h.UserID = strings.TrimSpace(userID)
}

func (h *HomeAssistantAskHandler) SetPersonalAssistantMemoryWriter(writer PersonalAssistantMemoryWriter) {
	h.PersonalAssistantMemory = writer
}

// SetWorkspaceBuildAvailable wires the "Build with your assistant" check. While
// it reports true, a request to create a workspace is offered as a build with
// the assistant instead of a direct create (FR41).
func (h *HomeAssistantAskHandler) SetWorkspaceBuildAvailable(available func(ctx context.Context) bool) {
	h.WorkspaceBuildAvailable = available
}

// buildInsteadOfCreate turns a detected create_workspace confirmation into a
// build_workspace one when the assistant can build it: accepting it opens the
// Create Workspace dialog in build mode with the user's sentence as the first
// turn, which goes through the blueprint pipeline. build_workspace is not a
// mutation, so the server never creates anything on its confirmation.
func (h *HomeAssistantAskHandler) buildInsteadOfCreate(ctx context.Context, conf *HomeActionConfirmation, prompt string, identity *HomeAssistantIdentity) *HomeActionConfirmation {
	if conf == nil || conf.ActionType != HomeActionCreateWorkspace || h.WorkspaceBuildAvailable == nil || !h.WorkspaceBuildAvailable(ctx) {
		return conf
	}
	assistant := "your assistant"
	if identity != nil && strings.TrimSpace(identity.DisplayName) != "" {
		assistant = strings.TrimSpace(identity.DisplayName)
	}
	arguments := map[string]any{"first_message": prompt}
	if name := actionArgString(conf.Arguments, "name"); name != "" {
		arguments["name"] = name
	}
	return &HomeActionConfirmation{
		ActionID:   "build-workspace",
		ActionType: HomeActionBuildWorkspace,
		Summary:    fmt.Sprintf("Build this workspace with %s? You'll see it set up the form and check it before anything is created.", assistant),
		Arguments:  arguments,
	}
}

func (h *HomeAssistantAskHandler) emitTrace(ctx context.Context, trace HomeAskTrace) {
	if h.Trace != nil {
		h.Trace.RecordAskOutcome(ctx, trace)
	}
}

// AskHandler is the HTTP entrypoint.
func (h *HomeAssistantAskHandler) AskHandler(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	var req HomeAssistantAskRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if h.ChatScans != nil && req.Context != nil && req.Context.Origin == "personal_assistant_panel" && req.Context.TaskID == "" {
		req.scanService, req.scanOwner = h.ChatScans(r)
	}
	resp := h.Ask(r.Context(), req)
	// Offers/receipts contain tab-local current state, never reusable grants.
	w.Header().Set("Cache-Control", "no-store")
	orihttp.WriteJSON(w, resp)
}

// Ask runs the harness and always returns a renderable response (errors are
// surfaced as helpful text + next-step actions rather than HTTP failures).
func (h *HomeAssistantAskHandler) Ask(ctx context.Context, req HomeAssistantAskRequest) (response HomeAssistantAskResponse) {
	defer func() { response.keepOnlyCard() }() // first, so it runs last
	prompt := strings.TrimSpace(req.Prompt)
	intent := strings.TrimSpace(req.Intent)
	if intent == "" {
		intent = homeAssistantAppIntrospectionIntent.Key
	}
	if req.ResearchApproval != nil {
		if req.ConfirmedAction != nil {
			return HomeAssistantAskResponse{Response: "Research approval cannot confirm an action. Nothing was sent or changed.", Intent: homeAssistantConversationIntent.Key, ModelUnavailable: true}
		}
		prompt = "Compare the results of this exact user-approved public lookup. Explain evidence limits, missing dependencies and useful reviewed next steps; do not execute anything."
		intent = homeAssistantConversationIntent.Key
	}

	workContext, contextErr := h.resolvePersonalAssistantContext(ctx)
	if contextErr != nil {
		return HomeAssistantAskResponse{
			Response: "Your personal assistant state is unavailable right now. Nothing was changed; reload and try again.",
			Intent:   intent, Actions: []HomeAction{{ID: "nav-home", Type: HomeActionNavigate, Label: "Return Home", Href: "/"}},
		}
	}
	if workContext != nil && workContext.NeedsHireOrRepair() {
		guidance := personalAssistantSetupGuidance(workContext)
		return HomeAssistantAskResponse{
			Response: guidance.Response, Intent: intent,
			Actions: []HomeAction{{
				ID: guidance.ActionID, Type: guidance.ActionType,
				Label: guidance.Label, Href: guidance.Href,
			}},
		}
	}
	identity := homeAssistantIdentity(workContext)

	// A hired-assistant conversation is validated against the relationship
	// resolved above before anything else runs. A conversation that may not be
	// used stops the request: no model call, no write, no confirmed action.
	conversation, refusal := h.openConversation(ctx, req.Conversation, workContext)
	if refusal != "" {
		return conversationRefusal(refusal, intent, identity)
	}

	if conversation != nil && conversation.id != "" && req.resume == nil && prompt != "" {
		if cards, ok := h.HQConnections.(HQCardBroker); ok && cards.DismissHQCard(ctx, conversation.id) {
			// Settling the receipt changed the canonical message epoch. Pin
			// this new turn after that change, without relaxing its save CAS.
			conversation, refusal = h.openConversation(ctx, req.Conversation, workContext)
			if refusal != "" {
				return conversationRefusal(refusal, intent, identity)
			}
		}
	}
	refs := req.Context
	if req.Conversation != nil && refs != nil {
		if refs.Origin == "" {
			copy := *refs
			copy.Origin = "personal_assistant_panel"
			refs = &copy
		} else if refs.Origin != "personal_assistant_panel" {
			return conversationRefusal(PersonalAssistantConversationOutOfScope, intent, identity)
		}
	}
	if refs == nil && req.Conversation != nil {
		refs = &HomeAssistantRouteContext{Origin: "personal_assistant_panel"}
	}
	// A folder path in the message is the user pointing at a folder. The turn
	// binds its workspace from the rest of what they wrote, so a folder that
	// shares a workspace's name is not taken for that workspace.
	folderPath, namesFolder := h.folderPathFound(prompt, req)
	bindPrompt := prompt
	if namesFolder {
		bindPrompt = withoutFolderPath(prompt, folderPath)
	}
	if isAssistantTodayQuestion(prompt) || isAssistantSnoozePrompt(prompt) {
		// A follow-up title is not a workspace override. Resolve the actual
		// page and pinned subject without interpreting the title as context.
		bindPrompt = ""
	}
	scope := h.bindWorkspaceTurn(ctx, bindPrompt, refs, workContext)
	if scope != nil {
		defer func() { response.WorkspaceContext = scope.attribution() }()
		if scope.projection.Status != assistantcontext.Available {
			message := "That workspace context could not be resolved. Nothing was sent or changed; refresh the context or ask from an app-wide page. Your draft is kept."
			if scope.projection.Reason == "subject_ambiguous" {
				message = "More than one workspace matches that reference. Which workspace do you mean? Nothing was sent or changed; your draft is kept."
			}
			return HomeAssistantAskResponse{Response: message, Intent: intent, Identity: identity, Conversation: unstoredConversation(conversation), ModelUnavailable: true}
		}
		ctx = context.WithValue(ctx, workspaceTurnContextKey{}, scope)
		if conversation != nil {
			conversation.turn = scope
			if conversation.context != nil {
				scope.researchRevision = conversation.context.Pin.Revision
				conversation.owner = scope.saveOwner()
			}
		}
	}

	if conversation != nil && refs != nil && refs.Origin == "personal_assistant_panel" &&
		req.ConfirmedAction == nil && req.Arrangement == nil && req.ResearchApproval == nil && isAssistantTodayQuestion(prompt) {
		if mode := personalReviewMode(prompt); mode != "" {
			if owner, ok := snoozeKey(workContext, scope, refs, conversation); ok && h.todayReviews != nil {
				h.todayReviews.forget(owner)
			}
			return h.answerPersonalReview(ctx, req, mode, refs, workContext, scope, conversation)
		}
		if req.FolderContext == nil && req.LinkContext == nil {
			return h.answerAssistantToday(ctx, prompt, refs, workContext, scope, conversation)
		}
	}
	if refs != nil && refs.Origin == "personal_assistant_panel" && isAssistantSnoozePrompt(req.Prompt) {
		return h.answerAssistantSnooze(ctx, req, refs, workContext, scope, conversation)
	}
	if owner, ok := snoozeKey(workContext, scope, refs, conversation); ok && h.todayReviews != nil {
		// Any unrelated current turn retires the live row selection.
		h.todayReviews.forget(owner)
	}

	// Own this turn before a model, hire proposal or action can also offer it.
	if conversation != nil && req.ConfirmedAction == nil && req.ResearchApproval == nil && req.FolderContext == nil && req.LinkContext == nil && req.Arrangement == nil && req.Draft == nil && req.resume == nil {
		if req.scanService != nil && workContext.State == "active" && workContext.AssistantID != "" {
			tool := req.scanService.ScanTool(ctx, req.scanOwner, awayreview.Requester{
				Workspace: conversation.scope.workspaceID, Agent: conversation.scope.agentName, Instance: workContext.ScanInstance,
				AssistantID: workContext.AssistantID, Conversation: conversation.id,
			}, prompt)
			if tool != nil {
				ctx = context.WithValue(ctx, scanToolKey{}, tool)
				defer func() {
					if c := response.Conversation; c != nil && c.Stored {
						response.ScanRequest = tool.Bind(ctx, c.ID, c.AssistantMessageID)
					}
				}()
				if awayreview.DirectScan(prompt) {
					answer := tool.LocalReply(ctx)
					return HomeAssistantAskResponse{Intent: homeAssistantConversationIntent.Key, Identity: identity, Response: answer, Conversation: h.storeTurn(ctx, conversation, prompt, answer)}
				}
			}
		}
		if offer := delegation.Recognize(prompt); offer != nil {
			answer := offer.Answer()
			return HomeAssistantAskResponse{Intent: homeAssistantConversationIntent.Key, Identity: identity, Response: answer, Delegation: offer, Conversation: h.storeTurn(ctx, conversation, prompt, answer)}
		}
	}

	// This branch advertises only arrangement tools. It precedes path-resolving
	// folder preparation, research, memory actions and the general tool loop.
	if req.Arrangement != nil {
		return h.answerArrangementTurn(ctx, req, prompt, identity, workContext, conversation)
	}

	var research *assistantResearchTurn
	if scope != nil && conversation != nil && h.Discovery != nil && h.ResearchReviews != nil {
		research = &assistantResearchTurn{handler: h, turn: scope, conversation: conversation, refs: *refs, budget: assistantdiscovery.NewTurnBudget(ctx, scope.ledger.charge), folder: req.FolderContext != nil, folderRef: req.FolderContext}
		defer research.budget.Close()
		defer func() { research.finalize(ctx, &response) }()
		ctx = context.WithValue(research.budget.Context(), researchTurnKey{}, research)
	}
	defer func() { response.ResearchCapability = h.researchCapability() }()
	if req.ResearchApproval != nil {
		if research == nil || research.approve(ctx, *req.ResearchApproval) != nil {
			return HomeAssistantAskResponse{Response: "That research review expired, changed, or became unavailable. Nothing was installed or granted; review the exact lookup again.", Intent: intent, Identity: identity, Conversation: unstoredConversation(conversation), ModelUnavailable: true}
		}
	}

	var folderTurn *preparedFolderTurn
	if req.FolderContext != nil {
		// Supplied but invalid context never degrades to a generic action or a
		// context-free model answer. A reference is not mutation confirmation.
		if conversation == nil || req.ConfirmedAction != nil || (req.Context != nil && req.Context.Origin != "personal_assistant_panel") {
			return folderTurnRefusal(foldercontext.ErrInvalid, identity, conversation)
		}
		target, err := h.folderTarget(conversation.scope, conversation.id, req.FolderContext.DraftID)
		if err != nil {
			return folderTurnRefusal(err, identity, conversation)
		}
		release, ok := h.folderRequests.enter(target)
		if !ok {
			return folderTurnRefusal(personalassistant.ErrFolderScanBusy, identity, conversation)
		}
		defer release()
		folderTurn, err = h.prepareFolderTurn(ctx, conversation, req.FolderContext)
		if err != nil {
			return folderTurnRefusal(err, identity, conversation)
		}
		intent = homeAssistantConversationIntent.Key
	}

	// A held link is reference data for an answered conversation turn, like a
	// folder: never a confirmation, never outside the panel.
	if req.LinkContext != nil {
		if conversation == nil || req.ConfirmedAction != nil || (req.Context != nil && req.Context.Origin != "personal_assistant_panel") {
			return linkTurnRefusal(identity, conversation)
		}
		linkTurn, err := h.prepareLinkTurn(req.LinkContext)
		if err != nil {
			return linkTurnRefusal(identity, conversation)
		}
		ctx = context.WithValue(ctx, linkTurnKey{}, linkTurn)
		defer func() { linkTurn.finalize(&response) }()
		intent = homeAssistantConversationIntent.Key
	}

	// Confirmed mutation path: execute only known action types (FR #24). The
	// relationship is freshly resolved above so stale/replaced HQ state cannot
	// execute a previously prepared action.
	// A conversation stores answered turns only. Action requests, confirmation
	// prompts, and their outcomes below are not stored in it, so every
	// assistant message in a conversation is a reply the user can point at, and
	// no stored text ever stands in for an approval.
	if req.ConfirmedAction != nil {
		resp := h.executeConfirmedAction(ctx, intent, *req.ConfirmedAction)
		resp.Identity = identity
		return resp
	}

	if prompt == "" {
		question := "What would you like to know about your workspaces, tickets, or activity?"
		if identity != nil {
			question = "What would you like help with today?"
		}
		return HomeAssistantAskResponse{Response: question, Intent: intent, Identity: identity}
	}

	// "Remember that…" never writes on its own. In a conversation it opens the
	// editable fact review; an allowlisted global preference keeps its existing
	// confirmation.
	if resp, handled := h.handleMemoryRequest(prompt, intent, identity, workContext, conversation != nil); handled {
		h.emitTrace(ctx, HomeAskTrace{Prompt: prompt, Intent: intent, Outcome: "confirmation_required", ConfirmedType: HomeActionRemember})
		return resp
	}

	// "Save this draft…" opens a review of a reply already in the conversation.
	// It runs before backlog capture so a draft is never captured as the
	// literal words of the request, and before any model call.
	if resp, handled := h.handleDraftSaveRequest(ctx, prompt, intent, identity, workContext, conversation); handled {
		return resp
	}

	// Canonical review metadata accompanies every model path, independently of
	// new setup options or whether the browser attached a live folder this turn.
	review := h.prepareReviewContext(ctx, conversation, folderTurn)
	ctx = context.WithValue(ctx, reviewContextKey{}, review)
	if shown := review.forDrawer(); shown != nil && shown.Status != "no_proposal" {
		// The drawer states the same review facts the model was given this turn.
		defer func() { response.FolderReviewContext, response.FolderReviewElsewhere = shown, shown.elsewhereRef() }()
	}

	if conversation != nil && folderTurn == nil && workspaceOnlyRequest(prompt) {
		// A folder in prose (or attached to a chat) is not a Files grant.
		// Hand off to the chooser without copying any path or token.
		answer := "Review a blank workspace. No agents will be added and nothing has been created."
		action := HomeAction{ID: "blank-workspace", Type: "blank_workspace_review", Label: "Review workspace"}
		var projects []HomeAction
		if namesFolder || strings.Contains(strings.ToLower(prompt), " from ") || strings.Contains(strings.ToLower(prompt), "folder") {
			answer = "Choose the folder on this Mac to review its workspace name and access. Nothing has been linked or created."
			action = HomeAction{ID: "choose-workspace-folder", Type: HomeActionNavigate, Label: "Choose a folder", Href: "/?panel=today&folder=explore"}
		} else if projects = h.secondBrainWorkspaceActions(ctx, prompt); len(projects) > 0 {
			answer = "Review the named project in the workspace form. Nothing has been created."
		}
		reply := HomeAssistantAskResponse{Response: answer, Intent: intent, Identity: identity, Conversation: h.storeTurn(ctx, conversation, prompt, answer)}
		if saved := reply.Conversation; saved != nil && saved.Stored {
			action.Arguments = map[string]any{"conversation_id": saved.ID, "state_version": workContext.StateVersion, "entry_point": "assistant_workspace_only", "name": workspaceRequestName(prompt)}
			reply.Actions = []HomeAction{action}
			if len(projects) > 0 {
				reply.Actions = projects
			}
		}
		return reply
	}
	if folderTurn != nil {
		h.prepareContinuity(ctx, prompt, conversation)
		// A folder Ori recognizes as something it can set up is answered by the
		// folder's own card (#689: the hire card, or the review it offers while
		// its plugin is missing), so the request's hire offer stays out of the
		// way; any other folder leaves it available, as a link does.
		if folderTurn.observation.DiscussionOnly {
			return h.answerFolderTurn(ctx, prompt, req.Draft, identity, workContext, conversation, folderTurn)
		}
		if h.folderOwnsTheOffer(ctx, folderTurn) {
			ctx = context.WithValue(ctx, hireProposalWithheldKey{}, true)
		} else if proposal := h.hireProposalForPrompt(ctx, conversation, prompt); proposal != nil {
			ctx = context.WithValue(ctx, hireProposalKey{}, proposal)
			defer func() { proposal.finalize(ctx, &response) }()
		}
		return h.answerFolderTurn(ctx, prompt, req.Draft, identity, workContext, conversation, folderTurn)
	}

	// Backlog capture (PRD workspace-backlog FR23-25) is checked as its own
	// step, separately from detectHomeMutationRequest, because a recognized-
	// but-unresolved workspace target must produce a user-readable decline
	// message rather than silently falling through to a normal chat answer.
	// What a message to a person says is not a request to Ori: "tell Dana to
	// create a task" creates nothing.
	messaging := conversation != nil && intent == homeAssistantConversationIntent.Key && h.asksForMessage(prompt, workContext)
	if messaging {
		// Neither check below applies.
	} else if conf, decline := h.detectBacklogCaptureRequest(prompt); conf != nil {
		h.emitTrace(ctx, HomeAskTrace{Prompt: prompt, Intent: intent, Outcome: "confirmation_required", ConfirmedType: conf.ActionType})
		return HomeAssistantAskResponse{
			Response:             conf.Summary,
			Intent:               intent,
			Identity:             identity,
			RequiresConfirmation: true,
			Confirmation:         conf,
		}
	} else if decline != "" {
		return HomeAssistantAskResponse{Response: decline, Intent: intent, Identity: identity}
	}

	// Whether this turn may operate the app is decided once, from the user's
	// own current words, before the legacy confirmations are consulted.
	operations := h.operationTurn(prompt, req.Operation, conversation, workContext, scope)

	// Explicit, supported mutation request: ask for confirmation before doing
	// anything (FR #24). Execution happens only on a follow-up with ConfirmedAction.
	// One request has one owner: where Ori can prepare a task in the real task
	// form, "create a task for Mixer…" is that operation's, not also the
	// one-click create that would hand the task to the entry agent unreviewed.
	// Every other confirmation keeps its request.
	if conf := h.detectHomeMutationRequest(prompt); conf != nil && !messaging && !operations.owns(conf) {
		conf = h.buildInsteadOfCreate(ctx, conf, prompt, identity)
		h.emitTrace(ctx, HomeAskTrace{Prompt: prompt, Intent: intent, Outcome: "confirmation_required", ConfirmedType: conf.ActionType})
		return HomeAssistantAskResponse{
			Response:             conf.Summary,
			Intent:               intent,
			Identity:             identity,
			RequiresConfirmation: true,
			Confirmation:         conf,
		}
	}

	// A hire proposal is part of the normal model turn, not a second generation
	// hidden behind magic wording. Folder setup retains its own review owner.
	if proposal := h.hireProposalForPrompt(ctx, conversation, prompt); proposal != nil {
		ctx = context.WithValue(ctx, hireProposalKey{}, proposal)
		defer func() { proposal.finalize(ctx, &response) }()
		if !namesFolder && operations == nil && req.LinkContext == nil && req.ResearchApproval == nil && req.Draft == nil && req.resume == nil {
			proposal.project = h.projectTurn(ctx, proposal, prompt)
			if proposal.project != nil {
				if answer, ok := proposal.localProject(ctx, prompt); ok {
					return HomeAssistantAskResponse{Response: answer, Identity: identity, Intent: intent, Conversation: h.storeTurn(ctx, conversation, prompt, answer)}
				}
			}
		}
	}
	if isAssistantWorkspaceReviewRequest(prompt) && conversation != nil {
		intent = homeAssistantConversationIntent.Key
	}

	// An explicit request to operate the app is answered in the conversation,
	// with the named operation tools and the operating skill for this turn
	// only. Nothing is recorded until the turn is stored.
	if scope != nil && conversation != nil {
		capability := h.operationCapability()
		defer func() { response.OperationCapability = &capability }()
	}
	if operations != nil {
		ctx = context.WithValue(ctx, operationTurnKey{}, operations)
		defer func() { operations.finalize(ctx, &response) }()
		intent = homeAssistantConversationIntent.Key
	}

	// An integration Ori has reviewed is named back with its guided setup
	// whenever the user's message names it, whatever else the turn does.
	if reviewed := h.reviewedIntegrationTurn(ctx, prompt); reviewed != nil {
		if namesFolder {
			// A folder called after an application is not the user naming it.
			reviewed.dropNamedOnlyInPath(bindPrompt)
		}
		ctx = context.WithValue(ctx, reviewedIntegrationTurnKey{}, reviewed)
		defer func() { reviewed.finalize(&response) }()
	}

	// A folder the user pointed at by its path gets a card to explore or link
	// it, never a refusal. Nothing in it is read before they confirm.
	if namesFolder {
		if folder := h.folderPathTurn(folderPath, scope); folder != nil {
			ctx = context.WithValue(ctx, folderPathTurnKey{}, folder)
			defer func() { folder.finalize(&response) }()
		}
	}

	h.prepareContinuity(ctx, prompt, conversation)
	promptSources := h.scopedPanelSources(ctx, h.Sources, scope)
	var history []llm.Message
	if conversation != nil {
		history = conversation.history
	}

	// An everyday request to the hired assistant: answer the request itself.
	// No Home Snapshot is injected and no app counts are reported; the
	// read-only home tools stay available in case the user asks about the app.
	if intent == homeAssistantConversationIntent.Key && workContext != nil && workContext.ReadyForWork() {
		// The saved draft the conversation is working on is read fresh for this
		// turn, so the assistant revises what is stored now, not a stale reply.
		savedDraft, draftContext := h.savedDraftPromptContext(req.Draft, workContext)
		var connected *PersonalAssistantWorkContext
		if conversation != nil && !simpleHQGreeting(prompt) {
			connected = workContext
		}
		if messaging && req.resume == nil {
			if line, actions := h.messageRefusal(ctx, workContext); line != "" {
				return HomeAssistantAskResponse{Response: line, Intent: intent, Identity: identity, Actions: actions, Conversation: h.storeTurn(ctx, conversation, prompt, line), DraftContext: draftContext}
			}
		}
		answer, err := h.runModel(ctx, modelTurn{
			connected:      connected,
			messaging:      messaging,
			originalPrompt: prompt,
			resume:         req.resume,
			conversation:   conversation,
			system:         buildAssistantConversationSystemPrompt(workContext),
			history:        history,
			user: func(provider string) string {
				return buildAssistantConversationUserPrompt(prompt, workContext.forRecipient(ctx, provider)) + savedDraft + linkTurnFrom(ctx).prompt()
			},
			sources:        promptSources,
			temperature:    0.6,
			externalRecall: workContext.MayRecallExternalMemory(),
			// Only the assistant's own conversation can add to the notes, not
			// Home's other answers.
			secondBrainCapture: workContext.MayRecallExternalMemory(),
		})
		var pause *hqCheckpoint
		if errors.As(err, &pause) {
			return h.pauseHQTurn(ctx, req, prompt, intent, identity, workContext, conversation, pause)
		}
		var message *messageReady
		if errors.As(err, &message) {
			h.emitTrace(ctx, HomeAskTrace{Prompt: prompt, Intent: intent, Outcome: "confirmation_required"})
			return h.answerWithMessageCard(ctx, prompt, intent, identity, workContext, conversation, message.draft)
		}
		if err != nil {
			resp := h.conversationModelUnavailable(ctx, prompt, intent, workContext, conversation, err)
			resp.DraftContext = draftContext
			return resp
		}
		answer = withHostLeads(ctx, answer)
		h.emitTrace(ctx, HomeAskTrace{Prompt: prompt, Intent: intent, Outcome: "answered"})
		userText := prompt
		if req.resume != nil {
			userText = ""
		} // already stored before the first card
		reply := HomeAssistantAskResponse{
			Response: answer, Intent: intent, Identity: identity,
			Conversation: h.storeTurn(ctx, conversation, userText, answer),
			DraftContext: draftContext,
		}
		if conversation != nil {
			reply.ServerReads = conversation.reads
		}
		if req.resume != nil && reply.Conversation != nil {
			reply.Conversation.UserMessageID = req.resume.userMessageID
		}
		// Without tools the model cannot offer a hire; the host's chip can.
		if chip := h.hireChipForRequest(prompt); chip != nil {
			reply.Actions = append(reply.Actions, *chip)
		}
		// A project of the user's second brain named in a workspace request gets
		// a button to the pre-filled form; nothing is created by the reply.
		reply.Actions = append(reply.Actions, h.secondBrainWorkspaceActions(ctx, prompt)...)
		return reply
	}

	window := NormalizeHomeDateWindow(req.DateWindow, DefaultHomeDateWindowForPrompt(prompt))
	snapshot := BuildHomeSnapshot(ctx, promptSources, window)
	if scope != nil {
		snapshot = boundedPanelSnapshot(snapshot)
	}

	answer, err := h.generateAnswer(ctx, prompt, intent, snapshot, promptSources, workContext, history)
	if err != nil {
		if conversation != nil {
			return h.conversationModelUnavailable(ctx, prompt, intent, workContext, conversation, err)
		}
		resp := h.modelUnavailableResponse(ctx, prompt, intent, snapshot, workContext, err)
		resp.Conversation = unstoredConversation(conversation)
		return resp
	}
	answer = withHostLeads(ctx, answer)

	actions := h.buildNextStepActions(intent, prompt, snapshot)
	meta := snapshot.Meta
	h.emitTrace(ctx, HomeAskTrace{Prompt: prompt, Intent: intent, Window: string(window), Outcome: "answered", ActionCount: len(actions), Degraded: meta.Degraded})
	return HomeAssistantAskResponse{
		Response:     answer,
		Intent:       intent,
		Identity:     identity,
		SnapshotMeta: &meta,
		Actions:      actions,
		Conversation: h.storeTurn(ctx, conversation, prompt, answer),
	}
}

// unstoredConversation reports a turn that was not stored, keeping the
// conversation the browser was in.
func unstoredConversation(conversation *openConversation) *HomeAssistantConversationState {
	if conversation == nil {
		return nil
	}
	return &HomeAssistantConversationState{ID: conversation.id, Title: conversation.title, HistoryTruncated: conversation.truncated, Continuity: conversation.continuity}
}

// chooseModelText is what a hired assistant with no Default model says wherever
// it cannot think: the same words as the banner on Home (BANNER_TEXT in
// choose-model-dialog.js).
const chooseModelText = "Hired — choose a model to chat."

// chooseModelAction is the one way out of it. The browser opens the picker
// where the person is; the address is for a client that cannot.
func chooseModelAction() HomeAction {
	return HomeAction{ID: "choose-model", Type: HomeActionNavigate, Label: "Choose a model", Href: "/settings#system-model"}
}

// conversationModelUnavailable is the honest "no answer" for a conversation
// turn. Nothing is stored and no other provider is tried; the browser keeps
// the user's text so it can be sent again.
func (h *HomeAssistantAskHandler) conversationModelUnavailable(ctx context.Context, prompt, intent string, workContext *PersonalAssistantWorkContext, conversation *openConversation, err error) HomeAssistantAskResponse {
	name := boundedContextText(workContext.DisplayName, 100)
	if name == "" {
		name = "Your assistant"
	}
	msg := fmt.Sprintf("%s could not get an answer from the Default model. Your draft is kept and no answer was saved. You can retry or open the workspace form manually.", name)
	reason := "provider_unavailable"
	state := unstoredConversation(conversation)
	if ctx.Err() != nil {
		err = ctx.Err()
	}
	switch {
	case errors.Is(err, errHireProposalInvalid):
		reason = "invalid_hire_proposal"
		msg = "The model returned a hire proposal that couldn't be safely used. Nothing was hired or created. Your draft is kept; try again, or hire from the Agents page."
	case errors.Is(err, context.DeadlineExceeded):
		reason = "model_timeout"
		msg = "The model took too long to answer. Your draft is kept and nothing was created; open the workspace form manually or try again."
	case errors.Is(err, context.Canceled):
		reason = "request_cancelled"
		msg = "The request was cancelled. No answer was saved and nothing was created. Your draft is kept."
	case errors.Is(err, errHomeModelNotConfigured):
		reason = "model_not_configured"
		msg = chooseModelText
	case providerOverloaded(err):
		reason = "provider_overloaded"
		msg = fmt.Sprintf("%s could not get an answer: the model is at capacity right now. Your draft is kept; try again in a moment.", name)
	case providerRefused(err):
		reason = "request_refused"
		msg = fmt.Sprintf("%s could not answer: the model's safety checks stopped the reply. Your draft is kept and no answer was saved. Try different words, or start a new conversation if it keeps happening.", name)
	}
	if errors.Is(err, assistantdiscovery.ErrReviewRefused) || errors.Is(err, errAssistantWorkspaceScopeChanged) {
		reason = "context_changed"
		msg = "The conversation or its permissions changed while this reply was being prepared. No answer was saved and no setup ran; reopen the context before trying again."
		if state != nil {
			state.Error = "context_save_failed"
		}
	}
	logger.Info("Home assistant answer unavailable", logger.Fields{"reason": reason})
	actions := []HomeAction{{ID: "nav-settings", Type: HomeActionNavigate, Label: "Go to Settings", Href: "/settings"}}
	switch reason {
	case "request_refused":
		actions = nil // no setting changes a refusal
	case "model_not_configured":
		actions = []HomeAction{chooseModelAction()}
	}
	h.emitTrace(ctx, HomeAskTrace{Prompt: prompt, Intent: intent, Outcome: "model_unavailable", ActionCount: len(actions)})
	return HomeAssistantAskResponse{
		Response: msg, Intent: intent, Identity: homeAssistantIdentity(workContext),
		Actions:          actions,
		Conversation:     state,
		ModelUnavailable: true,
		FailureReason:    reason,
	}
}

// providerRefused reports a reply the provider's safety checks stopped.
func providerRefused(err error) bool {
	typed, ok := llm.AsProviderError(err)
	return ok && typed.Category == llm.CategoryPolicyRejection
}

// providerOverloaded reports a model with no capacity: a provider that typed it,
// or one that only said so ("overloaded", "at capacity").
func providerOverloaded(err error) bool {
	if err == nil {
		return false
	}
	if typed, ok := llm.AsProviderError(err); ok {
		return typed.Category == llm.CategoryProviderOverloaded
	}
	text := strings.ToLower(err.Error())
	return strings.Contains(text, "overloaded") || strings.Contains(text, "at capacity")
}

func (h *HomeAssistantAskHandler) resolvePersonalAssistantContext(ctx context.Context) (*PersonalAssistantWorkContext, error) {
	if h == nil || h.PersonalAssistantContext == nil {
		return nil, nil
	}
	userID, err := h.currentAssistantUser(ctx)
	if err != nil {
		return nil, err
	}
	resolved, err := h.PersonalAssistantContext.ResolvePersonalAssistantContext(ctx, userID)
	if err != nil {
		return nil, err
	}
	return resolved, nil
}

func homeAssistantIdentity(workContext *PersonalAssistantWorkContext) *HomeAssistantIdentity {
	if workContext == nil || !workContext.ReadyForWork() {
		return nil
	}
	return &HomeAssistantIdentity{
		DisplayName: boundedContextText(workContext.DisplayName, 100),
		Role:        "Personal Assistant",
		State:       workContext.State,
	}
}

func (h *HomeAssistantAskHandler) generateAnswer(ctx context.Context, prompt, intent string, snapshot HomeSnapshot, promptSources HomeSnapshotSources, workContext *PersonalAssistantWorkContext, history []llm.Message) (string, error) {
	// First-run greeting: a user with no workspaces yet is at "first contact".
	// The behavior naturally turns off once they create their first workspace.
	firstRun := snapshot.Meta.WorkspaceCount == 0
	return h.runModel(ctx, modelTurn{
		system:  buildHomeSystemPromptWithAssistant(firstRun, workContext),
		history: history,
		user: func(provider string) string {
			return buildHomeUserPromptWithAssistant(prompt, intent, snapshot, workContext.forRecipient(ctx, provider))
		},
		sources:        promptSources,
		temperature:    0.3,
		externalRecall: workContext.MayRecallExternalMemory(),
	})
}

// plainTextReplies tells the model how its reply is shown. The assistant's
// reply is displayed as written, so Markdown markup reaches the user as literal
// asterisks and pound signs.
const plainTextReplies = "\nYour reply is shown to the user exactly as written, as plain text. Do not use Markdown markup: no ** or __ for emphasis, no # headings, no tables, no backticks. Write short paragraphs, and when a list helps, put each item on its own line starting with \"- \"."

// modelTurn is one prepared request to the system model: the system prompt,
// the bounded history of the current conversation (if any), and this turn.
type modelTurn struct {
	conversation   *openConversation
	originalPrompt string
	resume         *hqCheckpoint
	connected      *PersonalAssistantWorkContext // set only by the attended, hired conversation path
	messaging      bool                          // the prompt asks for a message to a person
	system         string
	history        []llm.Message
	user           func(provider string) string
	sources        HomeSnapshotSources
	temperature    float64
	// externalRecall offers memory_recall: set only for the hired, active
	// assistant's own turns.
	externalRecall bool
	// secondBrainCapture offers second_brain_capture: set only for the hired,
	// active assistant's own conversation.
	secondBrainCapture bool
}

// runModel sends one turn to the configured system model with the read-only
// home tools and returns the final text.
func (h *HomeAssistantAskHandler) runModel(ctx context.Context, turn modelTurn) (answer string, err error) {
	provider, model, err := h.resolveProvider()
	if err != nil {
		return "", err
	}
	scope := workspaceTurnFromContext(ctx)
	readers, files, overviewChars := false, false, 0
	defer func() { scope.logDiagnostics(ctx, readers, files, overviewChars, err != nil) }()
	var registry modelToolRegistry = newHomeToolRegistry(turn.sources)
	if scope != nil {
		if cp := turn.resume; cp != nil && cp.ledger != nil {
			scope.ledger = cp.ledger
		}
		scan, _ := ctx.Value(scanToolKey{}).(*awayreview.ScanTool)
		registry = &panelToolRegistry{scan: scan, handler: h, turn: scope, home: newHomeToolRegistry(h.scopedPanelSources(ctx, turn.sources, scope)), ledger: scope.ledger}
	}
	research := researchTurnFromContext(ctx)
	if research != nil {
		registry = &assistantResearchRegistry{base: registry, research: research}
	}
	proposal := hireProposalFromContext(ctx)
	if proposal != nil {
		if err := proposal.revalidate(ctx); err != nil {
			return "", err
		}
		registry = &hireProposalRegistry{base: registry, turn: proposal}
	}
	operations := operationTurnFromContext(ctx)
	if operations != nil {
		registry = &operationRegistry{base: registry, turn: operations}
	}
	recallOffered := turn.externalRecall && h.ExternalMemory != nil && provider.Capabilities().SupportsTools
	if recallOffered {
		registry = &externalMemoryRegistry{base: registry, recall: h.ExternalMemory}
	}
	capture := h.secondBrainCaptureTurn(ctx, turn.secondBrainCapture && provider.Capabilities().SupportsTools)
	if capture != nil {
		if cp := turn.resume; cp != nil && cp.captureID != "" {
			capture.requestID, capture.saved = cp.captureID, cp.savedNote
		}
		registry = &secondBrainCaptureRegistry{base: registry, turn: capture}
	}
	// A reader is offered only on a path that can run it; the prompt then says
	// exactly which readers exist, so no path claims a read it cannot make.
	var tools []llm.Tool
	if provider.Capabilities().SupportsTools {
		tools = registry.Definitions()
	}
	var inventory HQInventory
	connectedTools := make(map[string]HQTool)
	if owner, ok := conversationScope(turn.connected); ok && h.HQConnections != nil && provider.Capabilities().SupportsTools {
		inventory = h.HQConnections.HQInventory(ctx, owner.workspaceID, owner.agentName)
		for _, tool := range inventory.Tools {
			connectedTools[tool.Definition.Name] = tool
			tools = append(tools, tool.Definition)
		}
	}
	contacts := h.contactsTurn(ctx, turn, provider.Capabilities().SupportsTools)
	if contacts != nil {
		tools = append(tools, contactsDefinitions...)
	}
	// The operating skill is loaded only beside the operations it names. Tools
	// must never reach a model without the rules for using them.
	operatingSkill := ""
	if operations != nil {
		operatingSkill = operations.prompt(tools)
	}
	for _, tool := range tools {
		readers, files = readers || isReader(tool.Name), files || isFileReader(tool.Name)
	}
	overview := workspaceTurnPrompt(scope, readers, files) + reviewContextPrompt(ctx)
	overviewChars = evidenceSize(overview)
	if scope != nil {
		// The overview is workspace evidence too. It is charged before any
		// reader runs, so the turn's budget covers everything Ori supplied.
		scope.ledger.charge(evidenceSize(overview))
	}

	// The turn's rules travel as the request's system prompt, which every
	// provider sends; a system-role message is not part of every provider's
	// contract. Notes added later in the turn are appended to systemText, and
	// each request rebuilds its system prompt from it. The hire offer's rules
	// are among them: the tool's where it is offered, the folder card's where
	// a recognized folder owns the offer, the chip's where there are no tools.
	proposalPrompt := hireProposalManualInstructions
	if hireProposalWithheld(ctx) {
		proposalPrompt = hireProposalFolderInstructions
	} else if proposal != nil && provider.Capabilities().SupportsTools {
		proposalPrompt = hireProposalInstructions
		if proposal.project != nil {
			tools = append(tools, projectDefinition)
			proposalPrompt += proposal.project.instructions()
			if proposal.project.draft != nil {
				tools, contacts = []llm.Tool{projectDefinition}, nil
				proposalPrompt = proposal.project.instructions()
			}
		}
	}
	systemText := turn.system + plainTextReplies + researchSystemPrompt(research, provider.Capabilities().SupportsTools) + proposalPrompt
	if capture != nil {
		systemText += secondBrainCaptureInstructions
	}
	if contacts != nil {
		systemText += contactsInstructions
	}
	conversation := make([]llm.Message, 0, len(turn.history)+1)
	conversation = append(conversation, turn.history...)
	researchEvidence := ""
	if research != nil && research.result != nil {
		researchEvidence = researchReferencePrompt(*research.result)
	}
	recallPrompt := ""
	if recallOffered {
		recallPrompt = externalRecallPrompt
	}
	// Keep the checkpoint free of automatically supplied facts. Render the
	// current user message only on the outgoing copy, including on resumes
	// and the final synthesis, after the actual provider is known.
	userIndex := len(conversation)
	conversation = append(conversation, llm.NewUserMessage(""))
	suffix := overview + researchEvidence + reviewedIntegrationTurnFromContext(ctx).referencePrompt() + folderPathTurnFromContext(ctx).referencePrompt() + recallPrompt + proposal.prompt()
	messages := func() []llm.Message {
		out := append([]llm.Message(nil), conversation...)
		out[userIndex] = llm.NewUserMessage(turn.user(provider.Name()) + suffix)
		return out
	}
	if len(tools) == 0 && scope != nil {
		systemText += "\nThis configured provider cannot execute Ori-brokered readers. Use the validated overview and review controls only; explain any deeper-read limitation without claiming a read happened."
	}

	rounds := homeMaxToolRounds
	if extra := inventory.prompt(); extra != "" {
		systemText += extra
		rounds = 8
	}
	start := 0
	servedAction := false
	if cp := turn.resume; cp != nil {
		if provider.Name() != cp.provider || model != cp.model {
			return "", errAssistantWorkspaceScopeChanged
		}
		conversation, start, userIndex = cp.messages, cp.next, cp.userIndex
		if userIndex < 0 || userIndex >= len(conversation) {
			return "", errAssistantWorkspaceScopeChanged
		}
		turn.conversation.reads = cp.reads
		if cp.settled {
			tools = nil
			systemText += "\nThe card decision is final. Do not propose another card. Tell the person which calls ran, failed, or did not run. Declined means nothing was changed by that call."
		}
	}
	for round := start; round < rounds; round++ {
		if research != nil && research.revalidate(ctx) != nil {
			return "", assistantdiscovery.ErrReviewRefused
		}
		if err := h.revalidateWorkspaceTurn(ctx, scope); err != nil {
			return "", err
		}
		resp, chatErr := provider.Chat(ctx, llm.ChatRequest{
			Model:        model,
			SystemPrompt: assistantSystemPrompt(systemText, operatingSkill),
			Messages:     messages(),
			Tools:        tools,
			Temperature:  turn.temperature,
		})
		if chatErr != nil {
			return "", chatErr
		}
		if resp == nil {
			return "", errors.New("provider returned no response")
		}
		if proposal != nil && proposal.project != nil && proposal.project.draft != nil {
			if len(resp.ToolCalls) == 0 {
				return proposal.reviewProject(ctx, *proposal.project.draft)
			}
			if len(resp.ToolCalls) != 1 || resp.ToolCalls[0].Name != projectTool {
				return "", errHireProposalInvalid
			}
		}
		// The terminal proposal is validated/rendered by Ori, not followed by
		// another completion that could claim creation. Reject mixed batches
		// before executing ANY call; this tool grants no other operations.
		for _, call := range resp.ToolCalls {
			if call.Name == projectTool || call.Name == hireProposalTool {
				if proposal == nil || len(tools) == 0 || len(resp.ToolCalls) != 1 {
					return "", errHireProposalInvalid
				}
				if research != nil && research.revalidate(ctx) != nil {
					return "", assistantdiscovery.ErrReviewRefused
				}
				if call.Name == projectTool {
					if proposal.project == nil || round != 0 {
						return "", errHireProposalInvalid
					}
					return proposal.proposeProject(ctx, call.Arguments)
				}
				// The one line of prose beside the call is kept above the card.
				proposal.lead = hireProposalLead(resp.Content)
				return registry.Execute(ctx, call.Name, call.Arguments)
			}
		}
		if len(resp.ToolCalls) > 8 {
			return "", errors.New("tool call batch exceeds bounded turn limit")
		}
		if research != nil && research.revalidate(ctx) != nil {
			return "", assistantdiscovery.ErrReviewRefused
		}
		if len(resp.ToolCalls) == 0 {
			if !servedAction && (!turn.messaging || contacts == nil) && turn.resume == nil && operations == nil && !hireProposalWithheld(ctx) {
				if offer, ok := inventory.unansweredAction(ctx, proposal, turn.originalPrompt, resp.Content); ok {
					return offer, nil
				}
			}
			if strings.TrimSpace(resp.Content) == "" {
				return capture.appendSaved("I couldn't find anything to report for that."), nil
			}
			return capture.appendSaved(scope.finishAnswer(resp.Content)), nil
		}

		if len(tools) == 0 {
			return "", errors.New("provider returned unavailable tool calls")
		}
		calls := make([]llm.ToolCall, len(resp.ToolCalls))
		copy(calls, resp.ToolCalls)
		for i := range calls {
			if strings.TrimSpace(calls[i].ID) == "" {
				calls[i].ID = fmt.Sprintf("tool_%d_%d", round+1, i+1)
			}
		}
		assistantTurn := llm.AssistantTurn(resp)
		assistantTurn.ToolCalls = calls
		conversation = append(conversation, assistantTurn)
		// An operation is validated before anything in its batch acts: mixed
		// with any other call, the whole batch is refused and nothing runs.
		if len(calls) > 1 && slices.ContainsFunc(calls, func(call llm.ToolCall) bool { return assistantops.IsTool(call.Name) }) {
			for _, tc := range calls {
				conversation = append(conversation, llm.NewToolMessage(tc.ID, "ERROR: an Ori operation must be the only tool call in its step. Nothing in this step was run; read first, then call the operation by itself."))
			}
			continue
		}
		if contacts != nil && slices.ContainsFunc(calls, func(call llm.ToolCall) bool { return isContactsTool(call.Name) }) {
			if len(calls) > 1 {
				for _, tc := range calls {
					conversation = append(conversation, llm.NewToolMessage(tc.ID, "ERROR: "+contactsFindTool+" and "+contactsProposeTool+" must each be the only tool call in their step. Nothing in this step was run."))
				}
				continue
			}
			servedAction = true
			current, err := h.resolvePersonalAssistantContext(ctx)
			if err != nil || !sameHQHire(turn.connected, current) {
				return "", errAssistantWorkspaceScopeChanged
			}
			result, answer, err := contacts.execute(ctx, calls[0])
			if err != nil || answer != "" {
				return answer, err
			}
			conversation = append(conversation, llm.NewToolMessage(calls[0].ID, result))
			continue
		}
		cp := &hqCheckpoint{provider: provider.Name(), model: model, next: round + 1}
		for _, tc := range calls {
			if tool, ok := connectedTools[tc.Name]; ok {
				servedAction = true
				current, err := h.resolvePersonalAssistantContext(ctx)
				if err != nil || !sameHQHire(turn.connected, current) {
					return "", errAssistantWorkspaceScopeChanged
				}
				callCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
				call, err := tool.Prepare(callCtx, tc.Arguments)
				var result string
				if err == nil {
					if call.Write != nil {
						cp.writes = append(cp.writes, call.Write)
						cp.positions = append(cp.positions, len(conversation))
					} else if call.Read == nil {
						err = errors.New("tool unavailable; nothing ran")
					} else {
						if !turn.conversation.recordRead(call) {
							err = errors.New("read not run: arguments exceed the turn’s receipt limit")
						} else {
							result, err = call.Read(callCtx)
						}
					}
				}
				cancel()
				conversation = append(conversation, llm.NewToolMessage(tc.ID, hqReference(result, err)))
				continue
			}
			if tc.Name == secondBrainCaptureTool {
				servedAction = true
			}
			result, toolErr := registry.Execute(ctx, tc.Name, tc.Arguments)
			if toolErr != nil {
				result = "ERROR: " + toolErr.Error()
			}
			conversation = append(conversation, llm.NewToolMessage(tc.ID, result))
		}
		if len(cp.writes) > 0 {
			if scope != nil {
				cp.ledger = scope.ledger
			}
			if capture != nil {
				cp.captureID, cp.savedNote = capture.requestID, capture.saved
			}
			cp.reads = turn.conversation.reads
			cp.messages, cp.userIndex = conversation, userIndex
			return "", cp
		}
	}
	// Tool budget exhausted: make one final tool-free attempt for a summary.
	if err := h.revalidateWorkspaceTurn(ctx, scope); err != nil {
		return "", err
	}
	if scope != nil {
		// Readers are gone for the rest of this turn. Say so, or the model may
		// present what it managed to read as the whole picture.
		systemText += readerRoundsExhausted
	}
	if len(connectedTools) > 0 {
		systemText += "\nNo further server calls are available this turn. Say what you completed and what you did not get to."
	}
	// The closing reply of an operating turn still needs the skill's rules for
	// reporting what Ori returned.
	resp, chatErr := provider.Chat(ctx, llm.ChatRequest{Model: model, SystemPrompt: assistantSystemPrompt(systemText, operatingSkill), Messages: messages(), Temperature: turn.temperature})
	if chatErr != nil {
		return "", chatErr
	}
	if research != nil && research.revalidate(ctx) != nil {
		return "", assistantdiscovery.ErrReviewRefused
	}
	if strings.TrimSpace(resp.Content) == "" {
		return "I gathered some data but couldn't compose a final summary. Try narrowing the question.", nil
	}
	return scope.finishAnswer(resp.Content), nil
}

// assistantSystemPrompt is one request's system prompt: the turn's rules, then
// the operating skill when the turn offers operations, so the skill's tool
// rules close the prompt.
func assistantSystemPrompt(systemText, operatingSkill string) string {
	if strings.TrimSpace(operatingSkill) == "" {
		return systemText
	}
	return systemText + "\n\n" + operatingSkill
}

func (h *HomeAssistantAskHandler) resolveProvider() (llm.Provider, string, error) {
	if h.LLMFactory == nil || h.SystemModel == nil {
		return nil, "", errHomeModelNotConfigured
	}
	providerName, model := h.SystemModel.GetSystemModel()
	if strings.TrimSpace(providerName) == "" {
		return nil, "", errHomeModelNotConfigured
	}
	provider, err := h.LLMFactory.GetProvider(providerName)
	if err != nil {
		return nil, "", err
	}
	if strings.TrimSpace(model) == "" {
		if models := provider.DefaultModels(); len(models) > 0 {
			model = models[0]
		}
	}
	return provider, model, nil
}

func (h *HomeAssistantAskHandler) modelUnavailableResponse(ctx context.Context, prompt, intent string, snapshot HomeSnapshot, workContext *PersonalAssistantWorkContext, err error) HomeAssistantAskResponse {
	meta := snapshot.Meta
	msg := "I can't reach the Default model right now, so I can't compose a written summary. "
	way := HomeAction{ID: "nav-settings", Type: HomeActionNavigate, Label: "Go to Settings", Href: "/settings"}
	if errors.Is(err, errHomeModelNotConfigured) {
		msg = "No Default model is configured yet, so I can't answer in writing. Set one up in Settings and try again. "
		if workContext != nil && workContext.ReadyForWork() {
			msg = chooseModelText + " "
			way = chooseModelAction()
		}
	}
	msg += "Here's what I can point you to from your data: " + describeSnapshotBriefly(snapshot)
	actions := []HomeAction{way}
	actions = append(actions, h.buildNextStepActions(intent, "", snapshot)...)
	h.emitTrace(ctx, HomeAskTrace{Prompt: prompt, Intent: intent, Window: string(meta.Window), Outcome: "model_unavailable", ActionCount: len(actions), Degraded: meta.Degraded})
	return HomeAssistantAskResponse{Response: msg, Intent: intent, Identity: homeAssistantIdentity(workContext), SnapshotMeta: &meta, Actions: actions, ModelUnavailable: true}
}

func describeSnapshotBriefly(s HomeSnapshot) string {
	parts := []string{
		fmt.Sprintf("%d workspace(s)", s.Meta.WorkspaceCount),
		fmt.Sprintf("%d ticket(s) active %s", s.Meta.TaskCount, s.Meta.WindowLabel),
	}
	if s.Meta.OpportunityCount > 0 {
		parts = append(parts, fmt.Sprintf("%d open opportunity(ies)", s.Meta.OpportunityCount))
	}
	return strings.Join(parts, ", ") + "."
}

// executeConfirmedAction performs a previously-confirmed mutation. Non-mutating
// types must never reach here (the frontend executes navigation directly).
func (h *HomeAssistantAskHandler) executeConfirmedAction(ctx context.Context, intent string, action HomeAction) HomeAssistantAskResponse {
	if !homeMutatingActionTypes[action.Type] {
		return HomeAssistantAskResponse{Response: "That action doesn't require confirmation.", Intent: intent}
	}
	args := action.Arguments
	if action.Type == HomeActionRemember {
		if h.PersonalAssistantMemory == nil {
			return HomeAssistantAskResponse{Response: "Memory is unavailable in this build. Nothing was saved.", Intent: intent}
		}
		version, err := strconv.ParseInt(actionArgString(args, "state_version"), 10, 64)
		if err != nil || version < 1 {
			return HomeAssistantAskResponse{Response: "This memory proposal is stale. Nothing was saved; ask me to remember it again.", Intent: intent}
		}
		result, err := h.PersonalAssistantMemory.Remember(ctx, h.UserID, personalassistant.RememberRequest{
			IfVersion: version, Destination: personalassistant.MemoryDestination(actionArgString(args, "destination")),
			Text: actionArgString(args, "text"), Preference: actionArgString(args, "preference"), Value: actionArgString(args, "value"),
		})
		if err != nil {
			return HomeAssistantAskResponse{Response: "I couldn't save that memory. Nothing was changed; refresh and try again.", Intent: intent}
		}
		h.recordMutation(ctx, intent, HomeActionRemember)
		return HomeAssistantAskResponse{
			Response: "Saved that explicit memory. You can review, edit, or delete it at its source.", Intent: intent,
			Actions: []HomeAction{{ID: "open-saved-memory", Type: HomeActionNavigate, Label: "Review saved memory", Href: result.Href}},
		}
	}
	if h.Mutator == nil {
		return HomeAssistantAskResponse{Response: "I can't perform that change in this build yet.", Intent: intent}
	}
	switch action.Type {
	case HomeActionCreateWorkspace:
		name := actionArgString(args, "name")
		if name == "" {
			return HomeAssistantAskResponse{Response: "I need a name to create a workspace.", Intent: intent}
		}
		id, href, err := h.Mutator.CreateWorkspace(ctx, name, actionArgString(args, "description"))
		if err != nil {
			return HomeAssistantAskResponse{Response: "I couldn't create the workspace: " + err.Error(), Intent: intent}
		}
		h.recordMutation(ctx, intent, HomeActionCreateWorkspace)
		return HomeAssistantAskResponse{
			Response: fmt.Sprintf("Created workspace %q. Opening it now.", name),
			Intent:   intent,
			Actions:  []HomeAction{{ID: "open-created-ws", Type: HomeActionOpenWorkspace, Label: "Open " + name, Href: href, WorkspaceID: id}},
		}
	case HomeActionCreateTask:
		wsID := firstNonEmpty(action.WorkspaceID, actionArgString(args, "workspace_id"))
		desc := actionArgString(args, "description")
		if wsID == "" || desc == "" {
			return HomeAssistantAskResponse{Response: "I need a workspace and a description to create a ticket.", Intent: intent}
		}
		id, href, err := h.Mutator.CreateTask(ctx, wsID, desc)
		if err != nil {
			return HomeAssistantAskResponse{Response: "I couldn't create the ticket: " + err.Error(), Intent: intent}
		}
		h.recordMutation(ctx, intent, HomeActionCreateTask)
		return HomeAssistantAskResponse{
			Response: "Created the ticket.",
			Intent:   intent,
			Actions:  []HomeAction{{ID: "open-created-task", Type: HomeActionOpenWorkspace, Label: "Open workspace", Href: href, WorkspaceID: wsID, TaskID: id}},
		}
	case HomeActionCreateBacklogItem:
		wsID := firstNonEmpty(action.WorkspaceID, actionArgString(args, "workspace_id"))
		desc := actionArgString(args, "description")
		if wsID == "" || desc == "" {
			return HomeAssistantAskResponse{Response: "I need a workspace and a description to add to the backlog.", Intent: intent}
		}
		id, href, err := h.Mutator.CreateBacklogItem(ctx, wsID, desc)
		if err != nil {
			return HomeAssistantAskResponse{Response: "I couldn't add that to the backlog: " + err.Error(), Intent: intent}
		}
		h.recordMutation(ctx, intent, HomeActionCreateBacklogItem)
		return HomeAssistantAskResponse{
			Response: "Added to the backlog. It stays uncommitted until you promote it to Ready.",
			Intent:   intent,
			Actions:  []HomeAction{{ID: "open-created-backlog-item", Type: HomeActionOpenWorkspace, Label: "Open workspace", Href: href, WorkspaceID: wsID, TaskID: id}},
		}
	case HomeActionStartTask:
		wsID := firstNonEmpty(action.WorkspaceID, actionArgString(args, "workspace_id"))
		taskID := firstNonEmpty(action.TaskID, actionArgString(args, "task_id"))
		if wsID == "" || taskID == "" {
			return HomeAssistantAskResponse{Response: "I need a workspace and a ticket to start.", Intent: intent}
		}
		href, err := h.Mutator.StartTask(ctx, wsID, taskID)
		if err != nil {
			return HomeAssistantAskResponse{Response: "I couldn't start the ticket: " + err.Error(), Intent: intent}
		}
		h.recordMutation(ctx, intent, HomeActionStartTask)
		return HomeAssistantAskResponse{
			Response: "Started the ticket.",
			Intent:   intent,
			Actions:  []HomeAction{{ID: "open-started-task", Type: HomeActionOpenWorkspace, Label: "Open workspace", Href: href, WorkspaceID: wsID, TaskID: taskID}},
		}
	case HomeActionAssignAgent:
		wsID := firstNonEmpty(action.WorkspaceID, actionArgString(args, "workspace_id"))
		agentName := actionArgString(args, "agent_name")
		if wsID == "" || agentName == "" {
			return HomeAssistantAskResponse{Response: "I need a workspace and an agent to assign.", Intent: intent}
		}
		href, err := h.Mutator.AssignAgent(ctx, wsID, agentName)
		if err != nil {
			return HomeAssistantAskResponse{Response: "I couldn't assign the agent: " + err.Error(), Intent: intent}
		}
		h.recordMutation(ctx, intent, HomeActionAssignAgent)
		return HomeAssistantAskResponse{
			Response: "Assigned " + agentName + " to the workspace.",
			Intent:   intent,
			Actions:  []HomeAction{{ID: "open-assigned-ws", Type: HomeActionOpenWorkspace, Label: "Open workspace", Href: href, WorkspaceID: wsID}},
		}
	case HomeActionCreateAgent:
		name := actionArgString(args, "name")
		description := actionArgString(args, "description")
		if name == "" {
			return HomeAssistantAskResponse{Response: "I need a name to create an agent.", Intent: intent}
		}
		href, err := h.Mutator.CreateAgent(ctx, name, description)
		if err != nil {
			return HomeAssistantAskResponse{Response: "I couldn't create the agent: " + err.Error(), Intent: intent}
		}
		h.recordMutation(ctx, intent, HomeActionCreateAgent)
		return HomeAssistantAskResponse{
			Response: "Created the agent " + name + ".",
			Intent:   intent,
			Actions:  []HomeAction{{ID: "open-agents", Type: HomeActionNavigate, Label: "Open Agents", Href: href}},
		}
	case HomeActionRemoveAgent:
		wsID := firstNonEmpty(action.WorkspaceID, actionArgString(args, "workspace_id"))
		agentName := actionArgString(args, "agent_name")
		if wsID == "" || agentName == "" {
			return HomeAssistantAskResponse{Response: "I need a workspace and an agent to remove.", Intent: intent}
		}
		href, err := h.Mutator.RemoveAgent(ctx, wsID, agentName)
		if err != nil {
			return HomeAssistantAskResponse{Response: "I couldn't remove the agent: " + err.Error(), Intent: intent}
		}
		h.recordMutation(ctx, intent, HomeActionRemoveAgent)
		return HomeAssistantAskResponse{
			Response: "Removed " + agentName + " from the workspace.",
			Intent:   intent,
			Actions:  []HomeAction{{ID: "open-removed-ws", Type: HomeActionOpenWorkspace, Label: "Open workspace", Href: href, WorkspaceID: wsID}},
		}
	}
	return HomeAssistantAskResponse{Response: "Unsupported action.", Intent: intent}
}

func (h *HomeAssistantAskHandler) recordMutation(ctx context.Context, intent, actionType string) {
	h.emitTrace(ctx, HomeAskTrace{Intent: intent, Outcome: "mutation_executed", ActionCount: 1, ConfirmedType: actionType})
}

func actionArgString(args map[string]any, key string) string {
	if args == nil {
		return ""
	}
	if v, ok := args[key]; ok {
		return strings.TrimSpace(fmt.Sprint(v))
	}
	return ""
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}
