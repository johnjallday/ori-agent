package agenthttp

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"unicode"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/assistantcontext"
	"github.com/johnjallday/ori-agent/internal/delegation"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// CalendarOpsPreference is the narrow read Home calendar-intent routing needs
// to prefer the user's Calendar Ops Scheduler over generic agent scoring for
// personal-calendar prompts (FR53), instead of reimplementing Calendar Ops
// workspace resolution here. Implemented by calendarhttp.Handler.
type CalendarOpsPreference interface {
	// PreferredCalendarAgent reports the Calendar Ops entry agent's name when
	// the current user's active Calendar Ops workspace has an effective,
	// ready calendar binding. ok=false means "no preference" -- routing falls
	// back to normal generic agent scoring unchanged.
	PreferredCalendarAgent(ctx context.Context) (agentName string, ok bool)
}

type HomeAssistantRouteHandler struct {
	State                    store.Store
	WorkspaceResolver        *HomeAssistantWorkspaceResolver
	IntakeTraceStore         HomeAssistantIntakeTraceStore
	CalendarOpsPreference    CalendarOpsPreference
	PersonalAssistantContext PersonalAssistantContextProvider
	UserID                   string
	HasHQConnections         func(hq, hire string) bool // local settings only; never starts a server
	PanelContext             func(context.Context, string, *HomeAssistantRouteContext) (*assistantcontext.Attribution, error)
	FolderConversation       func(context.Context, *HomeAssistantConversationRef, *HomeAssistantFolderRef, *HomeAssistantRouteContext) (*HomeAssistantRouteResponse, error)
	// LinkConversation routes a turn that carries a held link to the
	// assistant's conversation, as FolderConversation does for a folder.
	LinkConversation  func(context.Context, *HomeAssistantConversationRef, *HomeAssistantLinkRef, *HomeAssistantRouteContext) (*HomeAssistantRouteResponse, error)
	ConversationRoute func(context.Context, *HomeAssistantConversationRef, *HomeAssistantRouteContext) error
	// OperationRequest reports an explicit request to operate the app that
	// this installation can carry out. Such a request stays in the hired
	// assistant's conversation, whatever else its words resemble.
	OperationRequest func(context.Context, string) bool
	// ReviewedIntegrationSetup reports a message that names an integration Ori
	// has reviewed whose guided setup is still open. The hired assistant
	// answers it, naming the integration and offering that setup; no
	// specialist or workspace owns that answer.
	ReviewedIntegrationSetup func(context.Context, string) bool
	// FolderPathNamed reports a message that points at a folder by its path.
	// The hired assistant answers it with the card to explore or link that
	// folder; no specialist or workspace chat can offer that card.
	FolderPathNamed func(context.Context, string) bool
	// MessageRequest reports a request to message a person. The hired
	// assistant answers it with a card, or says how to connect Beeper; a request that
	// names email is none of these and keeps its owner.
	MessageRequest  func(context.Context, string, *PersonalAssistantWorkContext) bool
	RuntimeResolver interface {
		ResolveAgentForWorkspace(agentName, workspaceID, nodeID string) (*workspace.ResolvedAgentRuntime, error)
	}
	SystemModelReader interface {
		GetSystemModel() (provider, model string)
	}
}

// SetCalendarOpsPreference wires the Calendar Ops preference read (FR53).
func (h *HomeAssistantRouteHandler) SetCalendarOpsPreference(pref CalendarOpsPreference) {
	h.CalendarOpsPreference = pref
}

// SetPersonalAssistantContextProvider makes pre-hire requests stop at setup and
// supplies active relationship context to normal routing.
func (h *HomeAssistantRouteHandler) SetPersonalAssistantContextProvider(provider PersonalAssistantContextProvider, userID string) {
	h.PersonalAssistantContext = provider
	h.UserID = strings.TrimSpace(userID)
}

type resolvedRouteAgent struct {
	*agent.Agent
	MCPServers []string
}

func NewHomeAssistantRouteHandler(state store.Store) *HomeAssistantRouteHandler {
	return &HomeAssistantRouteHandler{State: state}
}

func (h *HomeAssistantRouteHandler) SetSystemModelReader(reader interface {
	GetSystemModel() (provider, model string)
}) {
	h.SystemModelReader = reader
}

func (h *HomeAssistantRouteHandler) SetRuntimeResolver(resolver interface {
	ResolveAgentForWorkspace(agentName, workspaceID, nodeID string) (*workspace.ResolvedAgentRuntime, error)
}) {
	h.RuntimeResolver = resolver
	if h.WorkspaceResolver != nil {
		h.WorkspaceResolver.SetRuntimeResolver(resolver)
	}
}

func (h *HomeAssistantRouteHandler) SetWorkspaceResolver(resolver *HomeAssistantWorkspaceResolver) {
	h.WorkspaceResolver = resolver
	if resolver != nil && h.RuntimeResolver != nil {
		resolver.SetRuntimeResolver(h.RuntimeResolver)
	}
}

func (h *HomeAssistantRouteHandler) SetIntakeTraceStore(store HomeAssistantIntakeTraceStore) {
	h.IntakeTraceStore = store
}

type HomeAssistantRouteRequest struct {
	Prompt        string                        `json:"prompt"`
	Context       *HomeAssistantRouteContext    `json:"context,omitempty"`
	Conversation  *HomeAssistantConversationRef `json:"conversation,omitempty"`
	FolderContext *HomeAssistantFolderRef       `json:"folder_context,omitempty"`
	LinkContext   *HomeAssistantLinkRef         `json:"link_context,omitempty"`
}

type HomeAssistantRouteContext struct {
	ContextVersion       int    `json:"context_version,omitempty"`
	WorkspaceSlug        string `json:"workspace_slug,omitempty"`
	SelectionWorkspaceID string `json:"selection_workspace_id,omitempty"`
	SubjectWorkspaceID   string `json:"subject_workspace_id,omitempty"`
	Surface              string `json:"surface,omitempty"`
	PagePath             string `json:"page_path,omitempty"`
	WorkspaceID          string `json:"workspace_id,omitempty"`
	TaskID               string `json:"task_id,omitempty"`
	SessionID            string `json:"session_id,omitempty"`
	Origin               string `json:"origin,omitempty"`
}

type HomeAssistantRouteResponse struct {
	WorkspaceContext       *assistantcontext.Attribution     `json:"workspace_context,omitempty"`
	Intent                 string                            `json:"intent"`
	PersonalAssistantState string                            `json:"personal_assistant_state,omitempty"`
	AssistantName          string                            `json:"assistant_name,omitempty"`
	IntentVariant          string                            `json:"intent_variant,omitempty"`
	IntentLabel            string                            `json:"intent_label"`
	RoutingPolicy          string                            `json:"routing_policy"`
	ContextMode            string                            `json:"context_mode"`
	HandoffPolicy          string                            `json:"handoff_policy"`
	MatchedAgent           string                            `json:"matched_agent,omitempty"`
	Score                  int                               `json:"score"`
	RequiresCreation       bool                              `json:"requires_creation"`
	WorkspaceRecommended   bool                              `json:"workspace_recommended"`
	WorkspaceResolution    *HomeAssistantWorkspaceResolution `json:"workspace_resolution,omitempty"`
	RouteMode              string                            `json:"route_mode"`
	TargetSurface          string                            `json:"target_surface"`
	Reasons                []string                          `json:"reasons,omitempty"`
	SuggestedAgentName     string                            `json:"suggested_agent_name"`
}

var errHomeAssistantPromptRequired = errors.New("prompt is required")

type homeAssistantIntent struct {
	Key              string
	Label            string
	Keywords         []string
	PreferredPlugins []string
	SuggestedName    string
	MinScore         int
}

type routedAgentMatch struct {
	Name    string
	Agent   *agent.Agent
	Score   int
	Reasons []string
}

type normalizedHomeAssistantRouteContext struct {
	Surface     string
	PagePath    string
	WorkspaceID string
	TaskID      string
	SessionID   string
	Origin      string
}

const (
	homeAssistantPolicyAssistantOnly      = "assistant_only"
	homeAssistantPolicyAssistantPreferred = "assistant_preferred"
	homeAssistantPolicySpecialistRequired = "specialist_required"

	homeAssistantContextDirect    = "direct"
	homeAssistantContextWorkspace = "workspace"
	homeAssistantContextScratch   = "scratch"

	homeAssistantHandoffAssistant  = "assistant"
	homeAssistantHandoffSpecialist = "specialist"
	homeAssistantHandoffTool       = "tool"

	// homeAssistantRouteModeInline signals the frontend to answer the prompt
	// inline via the home harness (POST /api/home-assistant/ask) instead of
	// routing to an agent or workspace.
	homeAssistantRouteModeInline = "home_inline"
)

var (
	homeAssistantUtilityIntent = homeAssistantIntent{
		Key:              "utility_direct",
		Label:            "daily utility",
		Keywords:         []string{"time", "timezone", "clock", "date", "weather", "forecast", "temperature", "air quality", "aqi", "pollution", "pm2.5", "pm10", "convert", "conversion", "calculate", "calculator", "quick fact", "fact", "capital", "define", "definition"},
		PreferredPlugins: []string{"time", "weather", "calculator", "math", "search", "web"},
		SuggestedName:    "Utility Assistant",
		MinScore:         4,
	}
	homeAssistantTravelIntent = homeAssistantIntent{
		Key:              "travel_planning",
		Label:            "travel planning",
		Keywords:         []string{"trip", "travel", "itinerary", "vacation", "los angeles", "la", "weekend", "hotel", "flight"},
		PreferredPlugins: []string{"web", "weather", "maps", "search", "travel"},
		SuggestedName:    "Travel Planner",
		MinScore:         4,
	}
	homeAssistantEmailIntent = homeAssistantIntent{
		Key:              "email_check",
		Label:            "email triage",
		Keywords:         []string{"email", "inbox", "mail", "gmail", "outlook", "unread", "reply", "messages"},
		PreferredPlugins: []string{"email", "gmail", "outlook", "imap"},
		SuggestedName:    "Email Assistant",
		MinScore:         4,
	}
	homeAssistantCalendarIntent = homeAssistantIntent{
		Key:              "calendar_check",
		Label:            "calendar or schedule",
		Keywords:         []string{"calendar", "schedule", "meeting", "meetings", "appointment", "appointments", "availability", "free time", "busy", "free", "events"},
		PreferredPlugins: []string{"calendar", "schedule", "google-calendar"},
		SuggestedName:    "Calendar Assistant",
		MinScore:         4,
	}
	homeAssistantWorkspaceCreateIntent = homeAssistantIntent{
		Key:              "workspace_create",
		Label:            "workspace creation",
		Keywords:         []string{"create workspace", "new workspace", "workspace called", "workspace named"},
		PreferredPlugins: []string{},
		// Not "Workspace Assistant": that is one of the labels Issue #350 retires,
		// and this string is offered to the user as a name to create (FR61).
		SuggestedName: "Workspace Builder",
		MinScore:      4,
	}
	homeAssistantAppLaunchIntent = homeAssistantIntent{
		Key:              "app_launch",
		Label:            "app launch",
		Keywords:         []string{"open", "launch", "start", "run", "application", "app", "obsidian", "finder"},
		PreferredPlugins: []string{"shell", "executor", "desktop", "automation", "os-shell", "command"},
		SuggestedName:    "Desktop Launcher",
		MinScore:         4,
	}
	homeAssistantDefaultIntent = homeAssistantIntent{
		Key:              "general_task",
		Label:            "general work",
		Keywords:         []string{},
		PreferredPlugins: []string{},
		// Not "Task Assistant": another retired label, and this one surfaces in the
		// panel's routing summary for every unmatched request (FR61).
		SuggestedName: "General Specialist",
		MinScore:      3,
	}
	// homeAssistantAppIntrospectionIntent matches questions about the user's own
	// Ori data (activity/summary/recap over tasks, sessions, workspaces, usage).
	// Answered inline by the home harness.
	homeAssistantAppIntrospectionIntent = homeAssistantIntent{
		Key:           "app_introspection",
		Label:         "app activity",
		SuggestedName: "",
		MinScore:      3,
	}
	// homeAssistantAppNavigationIntent matches "where/how do I…/open <feature>"
	// requests about app features and locations. Answered inline + grounded in the
	// navigation catalog.
	homeAssistantAppNavigationIntent = homeAssistantIntent{
		Key:           "app_navigation",
		Label:         "app navigation",
		SuggestedName: "",
		MinScore:      3,
	}
	homeAssistantSpecificIntents = []homeAssistantIntent{
		homeAssistantUtilityIntent,
		homeAssistantTravelIntent,
		homeAssistantEmailIntent,
		homeAssistantCalendarIntent,
		homeAssistantWorkspaceCreateIntent,
	}
	homeAssistantWorkspaceScheduleSignals = []string{
		"workspace schedule", "scheduled task", "scheduled tasks", "scheduler", "next run", "next runs",
		"cron", "workspace tasks", "task schedule", "task schedules", "run today in this workspace",
	}
	homeAssistantPersonalCalendarSignals = []string{
		"my calendar", "calendar", "meeting", "meetings", "appointment", "appointments",
		"am i free", "availability", "free time", "busy", "event", "events",
	}
	homeAssistantCommonTokens = map[string]bool{
		"a": true, "an": true, "and": true, "are": true, "can": true, "do": true, "for": true, "help": true,
		"i": true, "in": true, "is": true, "it": true, "my": true, "of": true, "on": true, "open": true,
		"or": true, "please": true, "task": true, "that": true, "the": true, "this": true, "to": true,
		"want": true, "with": true, "you": true,
	}
	homeAssistantComplexProjectBuildVerbs = []string{
		"build", "create", "develop", "design", "implement", "make", "ship", "start", "set up", "setup",
	}
	homeAssistantComplexProjectTargets = []string{
		"website", "web site", "web app", "app", "application", "landing page", "dashboard", "product", "project", "platform", "system",
	}
	homeAssistantComplexProjectSignals = []string{
		"from scratch", "full stack", "frontend", "backend", "database", "authentication", "auth", "api", "deploy", "deployment", "production", "mvp", "architecture", "roadmap", "requirements",
	}
)

// RouteHandler classifies a home assistant prompt and finds the best existing agent.
// POST /api/home-assistant/route
func (h *HomeAssistantRouteHandler) RouteHandler(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}

	var req HomeAssistantRouteRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	if req.Conversation != nil {
		if h.ConversationRoute == nil && strings.TrimSpace(req.Conversation.ID) != "" {
			writeConversationRouteRefusal(w, &conversationRouteRefusal{code: PersonalAssistantConversationUnavailable})
			return
		}
		if h.ConversationRoute != nil {
			if err := h.ConversationRoute(r.Context(), req.Conversation, req.Context); err != nil {
				if !writeConversationRouteRefusal(w, err) {
					writeConversationRouteRefusal(w, &conversationRouteRefusal{code: PersonalAssistantConversationUnavailable})
				}
				return
			}
		}
		// Like Ask, an opaque conversation reference identifies the panel
		// path, never a workspace execution principal.
		if req.Context == nil {
			req.Context = &HomeAssistantRouteContext{Origin: "personal_assistant_panel"}
		} else if req.Context.Origin == "" {
			req.Context.Origin = "personal_assistant_panel"
		}
	}
	if req.FolderContext != nil {
		if h.FolderConversation == nil {
			writeFolderError(w, ErrPersonalAssistantFolderConflict)
			return
		}
		resp, err := h.FolderConversation(r.Context(), req.Conversation, req.FolderContext, req.Context)
		if err != nil {
			writeFolderError(w, err)
			return
		}
		orihttp.WriteJSON(w, resp)
		return
	}
	if req.LinkContext != nil {
		if h.LinkConversation == nil {
			_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{"error": "Links can’t be discussed here.", "code": PersonalAssistantLinkUnavailable})
			return
		}
		resp, err := h.LinkConversation(r.Context(), req.Conversation, req.LinkContext, req.Context)
		if err != nil {
			// Only a link that is gone is reported as gone; the browser lets
			// its chip go for that code alone.
			if errors.Is(err, errLinkNotHeld) {
				_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{"error": "The attached link is no longer held. Attach it again; your message is kept.", "code": PersonalAssistantLinkUnavailable})
				return
			}
			_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{"error": "This conversation can’t take that turn right now. Your message is kept; reopen the conversation and try again.", "code": PersonalAssistantConversationUnavailable})
			return
		}
		orihttp.WriteJSON(w, resp)
		return
	}
	resp, err := h.RoutePrompt(r.Context(), req.Prompt, req.Context)
	if err != nil {
		if errors.Is(err, errHomeAssistantPromptRequired) {
			orihttp.BadRequest(w, err.Error())
			return
		}
		orihttp.InternalError(w, err.Error())
		return
	}
	orihttp.WriteJSON(w, resp)
}

func (h *HomeAssistantRouteHandler) RoutePrompt(ctx context.Context, prompt string, routeRef *HomeAssistantRouteContext) (response *HomeAssistantRouteResponse, routeErr error) {
	context := routeRef
	if context != nil && context.Origin == "personal_assistant_panel" && h.PanelContext != nil {
		projection, err := h.PanelContext(ctx, prompt, context)
		if err != nil {
			return nil, err
		}
		defer func() {
			if response != nil {
				response.WorkspaceContext = projection
			}
		}()
		// Routing hints may use the verified ID, never the slug or a project
		// agent principal. Ask independently validates the references again.
		copy := *context
		copy.WorkspaceID = ""
		if projection != nil && projection.Subject != nil {
			copy.WorkspaceID = projection.Subject.ID
		}
		context = &copy
	}
	prompt = strings.TrimSpace(prompt)
	if prompt == "" {
		return nil, errHomeAssistantPromptRequired
	}

	workContext, err := h.resolvePersonalAssistantRouteContext(ctx)
	if err != nil {
		return nil, err
	}
	if workContext != nil && workContext.NeedsHireOrRepair() {
		routeMode, targetSurface, reason := "personal_assistant_hire", "hire", "personal assistant relationship is not ready for work"
		if workContext.NeedsHQ() {
			// Deterministic and honest: this relationship is already hired, so
			// the guidance names the real gap and the guided quest route rather
			// than reusing "hire" for a state that already has an identity.
			routeMode, targetSurface = "personal_assistant_build_hq", "build_hq"
			reason = "personal assistant is hired but has no Personal HQ yet"
		}
		return &HomeAssistantRouteResponse{
			Intent: "personal_assistant_setup", IntentLabel: "personal assistant setup",
			PersonalAssistantState: workContext.State,
			RoutingPolicy:          homeAssistantPolicyAssistantOnly, ContextMode: homeAssistantContextDirect,
			HandoffPolicy: homeAssistantHandoffAssistant, RequiresCreation: false,
			RouteMode: routeMode, TargetSurface: targetSurface,
			SuggestedAgentName: "Personal Assistant",
			Reasons:            []string{reason},
		}, nil
	}

	routeContext := normalizeHomeAssistantRouteContext(context)
	intent := h.classifyHomeIntent(prompt)
	hqAction := false
	// A workspace is browsing context, not a better agent owner for a hired
	// panel conversation. Keep explicit specialist/execution intents on their
	// existing gates; answer ordinary project questions in this conversation.
	if context != nil && context.Origin == "personal_assistant_panel" && workContext != nil && workContext.ReadyForWork() {
		// "Build / make / set up a workspace for …" is a request for a
		// workspace here, and gets the reviewed proposal that "create a
		// workspace for …" gets.
		if asksForWorkspaceInOtherWords(prompt) {
			intent = homeAssistantWorkspaceCreateIntent
		}
		if delegation.Recognize(prompt) != nil || isAssistantTodayQuestion(prompt) || isAssistantSnoozePrompt(prompt) || isAssistantWorkspaceReviewRequest(prompt) {
			return assistantConversationRoute(workContext), nil
		}
		if h.MessageRequest != nil && h.MessageRequest(ctx, prompt, workContext) {
			return assistantConversationRoute(workContext), nil
		}
		// One owner per request: where Ori can operate, "open the Album
		// workspace" is the assistant's to carry out, not a navigation answer,
		// an app launch or a specialist handoff. Elsewhere those keep it.
		if h.OperationRequest != nil && h.OperationRequest(ctx, prompt) {
			return assistantConversationRoute(workContext), nil
		}
		if action, _, _ := legacyWorkRequest(prompt); action != "" {
			return assistantConversationRoute(workContext), nil
		}
		// "Set up", "install" and "connect" read as execution below, which
		// would hand "can you set up the <integration> integration?" to a
		// specialist or the workspace's own chat. While its guided setup is
		// open, a named reviewed integration is the assistant's to answer.
		if h.ReviewedIntegrationSetup != nil && h.ReviewedIntegrationSetup(ctx, prompt) {
			return assistantConversationRoute(workContext), nil
		}
		// A message that leads with a path reads as a slash command below, and
		// "add", "open" or "connect" read as execution. A folder the user
		// pointed at is the assistant's to answer, with its card.
		if h.FolderPathNamed != nil && h.FolderPathNamed(ctx, prompt) {
			return assistantConversationRoute(workContext), nil
		}
		if intent.Key == homeAssistantAppIntrospectionIntent.Key || intent.Key == homeAssistantAppNavigationIntent.Key {
			return &HomeAssistantRouteResponse{Intent: intent.Key, IntentLabel: intent.Label, RouteMode: homeAssistantRouteModeInline, TargetSurface: "current", ContextMode: homeAssistantContextDirect, HandoffPolicy: homeAssistantHandoffAssistant, PersonalAssistantState: workContext.State}, nil
		}
		// The action shortcut is considered only after Ori's own owners. Keep
		// the normal specialist match below; an HQ connection is not a better
		// owner than an agent already equipped for this request.
		send := strings.HasPrefix(stripCompositionPolitePrefixes(normalizeRouteToken(prompt)), "send ")
		if owner, ok := conversationScope(workContext); ok && h.HasHQConnections != nil && !strings.HasPrefix(prompt, "/") && intent.Key != homeAssistantWorkspaceCreateIntent.Key && (panelExplicitExecution(prompt) || send) {
			hqAction = h.HasHQConnections(owner.workspaceID, owner.agentName)
			// A bare delivery request ("send Dana the invoice") need not use
			// the word email. Give the email specialist the normal first match.
			if hqAction && send && intent.Key == homeAssistantDefaultIntent.Key {
				intent = homeAssistantEmailIntent
			}
		}
		if isAssistantDraftSaveRequest(prompt) || isAssistantMemoryRequest(prompt) || panelExploratoryRequest(prompt) ||
			(intent.Key == homeAssistantUtilityIntent.Key && projectOpening(prompt) != "") ||
			((intent.Key == homeAssistantDefaultIntent.Key || intent.Key == homeAssistantWorkspaceCreateIntent.Key) && !panelExplicitExecution(prompt)) ||
			((intent.Key == homeAssistantEmailIntent.Key || intent.Key == homeAssistantCalendarIntent.Key || intent.Key == homeAssistantTravelIntent.Key) &&
				!panelExplicitExecution(prompt) && !isCompositionRequest(prompt) && !panelSpecialistRequest(prompt)) {
			return assistantConversationRoute(workContext), nil
		}
	}
	intentVariant := detectHomeAssistantIntentVariant(prompt, intent, routeContext)
	workspaceRecommended := shouldRecommendWorkspace(prompt, intent)
	routeMode, targetSurface := determineRouteModeAndTargetSurface(intent, intentVariant, routeContext, workspaceRecommended)
	routingPolicy := determineRoutingPolicy(intent, intentVariant, routeMode, targetSurface, routeContext)
	contextMode := determineHomeAssistantContextMode(routeMode)
	handoffPolicy := determineHomeAssistantHandoffPolicy(intent, intentVariant)

	var workspaceResolution *HomeAssistantWorkspaceResolution
	if contextMode == homeAssistantContextWorkspace && h.WorkspaceResolver != nil {
		workspaceResolution = h.WorkspaceResolver.Resolve(prompt, routeContext)
	}

	agentRouteContext := routeContext
	if workspaceResolution != nil &&
		(workspaceResolution.State == homeAssistantWorkspaceStateConfident ||
			workspaceResolution.State == homeAssistantWorkspaceStateNeedsRepair) &&
		strings.TrimSpace(workspaceResolution.SelectedWorkspaceID) != "" {
		agentRouteContext.WorkspaceID = strings.TrimSpace(workspaceResolution.SelectedWorkspaceID)
	}

	match := h.calendarOpsPreferredMatch(ctx, intent, intentVariant, routeContext)
	if match == nil {
		match = h.findBestMatch(prompt, intent, agentRouteContext)
	}
	// No match means no match: there is no hidden default agent to fall back
	// to. An everyday request is the Personal Assistant's, routed above.

	if context != nil && context.Origin == "personal_assistant_panel" && workContext != nil && workContext.ReadyForWork() && isCompositionRequest(prompt) && (match == nil || isAssistantOwnAgent(match.Name, workContext)) {
		return assistantConversationRoute(workContext), nil
	}
	if hqAction && (match == nil || isAssistantOwnAgent(match.Name, workContext)) {
		return assistantConversationRoute(workContext), nil
	}
	if (context == nil || context.Origin != "personal_assistant_panel" || !panelExplicitExecution(prompt)) &&
		routesToAssistantConversation(workContext, prompt, intent, routeContext, workspaceRecommended, match) {
		return assistantConversationRoute(workContext), nil
	}

	resp := &HomeAssistantRouteResponse{
		Intent:               intent.Key,
		IntentVariant:        intentVariant,
		IntentLabel:          intent.Label,
		RoutingPolicy:        routingPolicy,
		ContextMode:          contextMode,
		HandoffPolicy:        handoffPolicy,
		RequiresCreation:     true,
		WorkspaceRecommended: workspaceRecommended,
		WorkspaceResolution:  workspaceResolution,
		RouteMode:            routeMode,
		TargetSurface:        targetSurface,
		SuggestedAgentName:   intent.SuggestedName,
	}
	if workContext != nil && workContext.ReadyForWork() {
		resp.PersonalAssistantState = workContext.State
		resp.AssistantName = boundedContextText(workContext.DisplayName, 100)
	}

	if match != nil {
		resp.MatchedAgent = match.Name
		resp.Score = match.Score
		resp.RequiresCreation = false
		resp.Reasons = match.Reasons
	}

	return resp, nil
}

func (h *HomeAssistantRouteHandler) resolvePersonalAssistantRouteContext(ctx context.Context) (*PersonalAssistantWorkContext, error) {
	if h == nil || h.PersonalAssistantContext == nil {
		return nil, nil
	}
	userID := strings.TrimSpace(h.UserID)
	if userID == "" {
		userID = "local"
	}
	resolved, err := h.PersonalAssistantContext.ResolvePersonalAssistantContext(ctx, userID)
	if err != nil {
		return nil, err
	}
	return resolved, nil
}

// calendarOpsPreferredMatch prefers the user's Calendar Ops Scheduler for a
// calendar_check prompt when their Calendar Ops workspace has an effective,
// ready calendar binding (FR53). It returns nil (no preference, fall back to
// findBestMatch unchanged) whenever CalendarOpsPreference isn't wired, the
// intent isn't calendar_check, the request is workspace-schedule ambiguity
// inside a workspace (which must keep routing to that workspace's own task
// scheduler, not Calendar Ops), or the preference read itself says no.
func (h *HomeAssistantRouteHandler) calendarOpsPreferredMatch(ctx context.Context, intent homeAssistantIntent, intentVariant string, routeContext normalizedHomeAssistantRouteContext) *routedAgentMatch {
	if h == nil || h.CalendarOpsPreference == nil || h.State == nil {
		return nil
	}
	if intent.Key != homeAssistantCalendarIntent.Key {
		return nil
	}
	if intentVariant == "workspace_schedule" && routeContext.hasWorkspaceContext() {
		return nil
	}

	agentName, ok := h.CalendarOpsPreference.PreferredCalendarAgent(ctx)
	agentName = strings.TrimSpace(agentName)
	if !ok || agentName == "" {
		return nil
	}
	ag, exists := h.State.GetAgent(agentName)
	if !exists || ag == nil || ag.Status == types.AgentStatusDisabled {
		return nil
	}
	return &routedAgentMatch{
		Name:    agentName,
		Agent:   ag,
		Score:   intent.MinScore,
		Reasons: []string{"calendar ops workspace has a ready calendar connector"},
	}
}

func detectHomeAssistantIntent(prompt string) homeAssistantIntent {
	if shouldClassifyWorkspaceCreate(prompt) {
		return homeAssistantWorkspaceCreateIntent
	}

	selectedIntent := homeAssistantDefaultIntent
	selectedScore := 0
	text := normalizeRouteToken(prompt)

	for _, intent := range homeAssistantSpecificIntents {
		score := 0
		for _, keyword := range intent.Keywords {
			if containsRoutePhrase(text, keyword) {
				score++
			}
		}
		if score > selectedScore {
			selectedIntent = intent
			selectedScore = score
		}
	}

	if selectedScore > 0 {
		return selectedIntent
	}

	if _, ok := parseHomeAssistantAppLaunchPrompt(prompt); ok {
		return homeAssistantAppLaunchIntent
	}

	return selectedIntent
}

// classifyHomeIntent layers the app_introspection / app_navigation intents on top
// of detectHomeAssistantIntent. It only overrides the generic fallback and the
// app_launch case, so specific intents (utility/calendar/email/travel/
// workspace_create) keep their precedence (FR #4). app_navigation beats
// app_launch when the "open …" target is a known app feature or a real workspace
// ("open Action Center" / "open the Q3 Planning workspace"), while "open Safari"
// stays app_launch.
func (h *HomeAssistantRouteHandler) classifyHomeIntent(prompt string) homeAssistantIntent {
	base := detectHomeAssistantIntent(prompt)
	switch base.Key {
	case homeAssistantDefaultIntent.Key:
		if h.isAppNavigationPrompt(prompt) {
			return homeAssistantAppNavigationIntent
		}
		if isAppIntrospectionPrompt(prompt) {
			return homeAssistantAppIntrospectionIntent
		}
	case homeAssistantAppLaunchIntent.Key:
		if h.isAppNavigationPrompt(prompt) {
			return homeAssistantAppNavigationIntent
		}
	}
	return base
}

func (h *HomeAssistantRouteHandler) workspaceStoreOrNil() workspace.Store {
	if h == nil || h.WorkspaceResolver == nil {
		return nil
	}
	return h.WorkspaceResolver.WorkspaceStore
}

// isAppNavigationPrompt reports whether the prompt is asking to find/open an app
// destination: it needs a navigation cue plus a real target (a catalog feature or
// an existing workspace name). Requiring a real target keeps introspection asks
// like "summarize my mcp usage" out of navigation.
func (h *HomeAssistantRouteHandler) isAppNavigationPrompt(prompt string) bool {
	if !hasNavigationCue(prompt) {
		return false
	}
	if promptMatchesNavCatalog(prompt) {
		return true
	}
	return promptMentionsWorkspaceByName(h.workspaceStoreOrNil(), prompt)
}

func hasNavigationCue(prompt string) bool {
	p := normalizeRouteToken(prompt)
	for _, cue := range []string{
		"where", "how do i", "how can i", "how to", "take me to", "go to",
		"navigate", "open", "show me", "which page", "what page", "find the",
		"get to", "bring up",
	} {
		if strings.Contains(p, cue) {
			return true
		}
	}
	return false
}

// isAppIntrospectionPrompt reports whether the prompt asks about the user's own
// Ori data/activity.
func isAppIntrospectionPrompt(prompt string) bool {
	p := normalizeRouteToken(prompt)
	if p == "" {
		return false
	}
	for _, phrase := range []string{
		"task activity", "my tasks", "my workspaces", "my sessions", "my activity",
		"what did i work on", "what have i been working", "what's pending", "whats pending",
		"how many tasks", "recap", "across my workspaces", "all my workspaces", "my recent",
	} {
		if strings.Contains(p, phrase) {
			return true
		}
	}
	hasVerb := containsAnyToken(p, []string{"summarize", "summary", "overview", "recap", "report", "review", "status"})
	hasNoun := containsAnyToken(p, []string{
		"task", "tasks", "workspace", "workspaces", "session", "sessions",
		"activity", "opportunity", "opportunities", "usage", "cost", "spending",
	})
	return hasVerb && hasNoun
}

func containsAnyToken(normalizedPrompt string, needles []string) bool {
	for _, n := range needles {
		if strings.Contains(normalizedPrompt, n) {
			return true
		}
	}
	return false
}

func detectHomeAssistantIntentVariant(prompt string, intent homeAssistantIntent, context normalizedHomeAssistantRouteContext) string {
	if intent.Key != homeAssistantCalendarIntent.Key {
		return ""
	}

	normalized := normalizeRouteToken(prompt)
	if normalized == "" {
		return "personal_calendar"
	}

	if promptContainsAnyRoutePhrase(normalized, homeAssistantWorkspaceScheduleSignals) {
		return "workspace_schedule"
	}
	if promptContainsAnyRoutePhrase(normalized, homeAssistantPersonalCalendarSignals) {
		return "personal_calendar"
	}
	if context.hasWorkspaceSurfaceContext() && strings.Contains(normalized, "schedule") {
		return "ambiguous"
	}
	return "personal_calendar"
}

func (h *HomeAssistantRouteHandler) findBestMatch(prompt string, intent homeAssistantIntent, routeContext normalizedHomeAssistantRouteContext) *routedAgentMatch {
	names := h.State.ListAgents()
	if len(names) == 0 {
		return nil
	}
	// No agent is preferred on a tie: a hidden favourite is exactly the
	// default agent this router must not have.
	current := ""

	var best *routedAgentMatch
	for _, name := range names {
		baseAgent, ok := h.State.GetAgent(name)
		if !ok || baseAgent == nil {
			continue
		}
		if baseAgent.Status == types.AgentStatusDisabled {
			continue
		}
		ag := h.resolveAgentForContext(name, baseAgent, routeContext)
		if ag == nil || ag.Status == types.AgentStatusDisabled {
			continue
		}

		candidate := scoreAgentForIntent(name, current, ag, intent, prompt)
		if isBetterMatch(candidate, best, current) {
			best = candidate
		}
	}

	if best == nil || best.Score < intent.MinScore {
		return nil
	}
	if intent.Key == homeAssistantDefaultIntent.Key && len(best.Reasons) == 0 {
		return nil
	}
	return best
}

func (h *HomeAssistantRouteHandler) resolveAgentForContext(
	agentName string,
	baseAgent *agent.Agent,
	routeContext normalizedHomeAssistantRouteContext,
) *resolvedRouteAgent {
	if h == nil || h.RuntimeResolver == nil || strings.TrimSpace(routeContext.WorkspaceID) == "" {
		return &resolvedRouteAgent{Agent: baseAgent}
	}

	resolved, err := h.RuntimeResolver.ResolveAgentForWorkspace(agentName, routeContext.WorkspaceID, "")
	if errors.Is(err, workspace.ErrAgentPaused) {
		return nil
	}
	if err != nil || resolved == nil || resolved.Agent == nil {
		return &resolvedRouteAgent{Agent: baseAgent}
	}
	return &resolvedRouteAgent{
		Agent:      resolved.Agent,
		MCPServers: append([]string{}, resolved.MCPServers...),
	}
}

func isBetterMatch(candidate, best *routedAgentMatch, current string) bool {
	if candidate == nil {
		return false
	}
	if best == nil {
		return true
	}
	if candidate.Score != best.Score {
		return candidate.Score > best.Score
	}

	if candidate.Name == current && best.Name != current {
		return true
	}
	if best.Name == current && candidate.Name != current {
		return false
	}

	candidateActive := candidate.Agent != nil && candidate.Agent.Status == types.AgentStatusActive
	bestActive := best.Agent != nil && best.Agent.Status == types.AgentStatusActive
	if candidateActive != bestActive {
		return candidateActive
	}

	return strings.ToLower(candidate.Name) < strings.ToLower(best.Name)
}

func scoreAgentForIntent(name, current string, ag *resolvedRouteAgent, intent homeAssistantIntent, prompt string) *routedAgentMatch {
	summary := buildAgentSummary(name, ag)
	mcpServers := extractNormalizedMCPServerNames(ag)
	lowerName := normalizeRouteToken(name)
	promptTokens := tokenizePrompt(prompt)
	routingProfile := agentRoutingProfile(ag)
	score := 0
	reasons := make([]string, 0, 3)

	routingScore, routingReasons := scoreRoutingProfile(prompt, promptTokens, routingProfile)
	score += routingScore
	for _, reason := range routingReasons {
		reasons = appendReason(reasons, reason)
	}

	for _, keyword := range intent.Keywords {
		if keyword == "" {
			continue
		}
		if containsRoutePhrase(summary, keyword) {
			score += 2
			reasons = appendReason(reasons, `matches "`+keyword+`"`)
		}
	}

	for _, preferredPlugin := range intent.PreferredPlugins {
		if preferredPlugin == "" {
			continue
		}
		for _, server := range mcpServers {
			if strings.Contains(server, preferredPlugin) {
				score += 3
				reasons = appendReason(reasons, "has MCP support for "+preferredPlugin)
				break
			}
		}
	}

	if ag.Status == types.AgentStatusActive {
		score++
	}
	if ag.Metadata != nil && ag.Metadata.Favorite {
		score++
	}
	if name == current {
		score++
	}

	for _, token := range promptTokens {
		if !isSignalPromptToken(token) {
			continue
		}
		if strings.Contains(lowerName, token) {
			score++
			reasons = appendReason(reasons, `name overlaps "`+token+`"`)
		}
	}

	if intent.Key == homeAssistantDefaultIntent.Key {
		for _, token := range promptTokens {
			if !isSignalPromptToken(token) {
				continue
			}
			if strings.Contains(summary, token) {
				score += 2
				reasons = appendReason(reasons, `context overlaps "`+token+`"`)
			}
		}
	}

	return &routedAgentMatch{
		Name:    name,
		Agent:   ag.Agent,
		Score:   score,
		Reasons: reasons,
	}
}

func isSignalPromptToken(token string) bool {
	if len(token) < 4 {
		return false
	}
	return !homeAssistantCommonTokens[token]
}

func buildAgentSummary(name string, ag *resolvedRouteAgent) string {
	parts := []string{
		normalizeRouteToken(name),
		normalizeRouteToken(string(ag.Role)),
	}

	if ag.Metadata != nil {
		if ag.Metadata.Description != "" {
			parts = append(parts, normalizeRouteToken(ag.Metadata.Description))
		}
		if len(ag.Metadata.Tags) > 0 {
			parts = append(parts, normalizeRouteToken(strings.Join(ag.Metadata.Tags, " ")))
		}
	}

	if len(ag.Capabilities) > 0 {
		parts = append(parts, normalizeRouteToken(strings.Join(ag.Capabilities, " ")))
	}

	mcpServerNames := extractNormalizedMCPServerNames(ag)
	if len(mcpServerNames) > 0 {
		parts = append(parts, strings.Join(mcpServerNames, " "))
	}
	if profile := agentRoutingProfile(ag); profile != nil {
		if len(profile.MatchPhrases) > 0 {
			parts = append(parts, normalizeRouteToken(strings.Join(profile.MatchPhrases, " ")))
		}
		if len(profile.ExampleRequests) > 0 {
			parts = append(parts, normalizeRouteToken(strings.Join(profile.ExampleRequests, " ")))
		}
		if len(profile.Domains) > 0 {
			parts = append(parts, normalizeRouteToken(strings.Join(profile.Domains, " ")))
		}
		if len(profile.ExternalSystems) > 0 {
			parts = append(parts, normalizeRouteToken(strings.Join(profile.ExternalSystems, " ")))
		}
		if profile.SideEffects != "" {
			parts = append(parts, normalizeRouteToken(profile.SideEffects))
		}
	}

	return strings.Join(parts, " ")
}

func agentRoutingProfile(ag *resolvedRouteAgent) *types.AgentRoutingProfile {
	if ag == nil || ag.Metadata == nil {
		return nil
	}
	return ag.Metadata.RoutingProfile
}

func scoreRoutingProfile(prompt string, promptTokens []string, profile *types.AgentRoutingProfile) (int, []string) {
	if profile == nil {
		return 0, nil
	}

	normalizedPrompt := normalizeRouteToken(prompt)
	score := 0
	reasons := make([]string, 0, 3)

	for _, phrase := range profile.MatchPhrases {
		normalizedPhrase := normalizeRouteToken(phrase)
		if normalizedPhrase == "" {
			continue
		}
		if strings.Contains(normalizedPrompt, normalizedPhrase) || strings.Contains(normalizedPhrase, normalizedPrompt) {
			score += 4
			reasons = appendReason(reasons, `routing phrase matches "`+strings.TrimSpace(phrase)+`"`)
		}
	}

	for _, domain := range profile.Domains {
		normalizedDomain := normalizeRouteToken(domain)
		if normalizedDomain == "" {
			continue
		}
		if strings.Contains(normalizedPrompt, normalizedDomain) {
			score += 2
			reasons = appendReason(reasons, `domain matches "`+strings.TrimSpace(domain)+`"`)
		}
	}

	targetApp, hasTargetApp := parseHomeAssistantAppLaunchPrompt(prompt)
	normalizedTargetApp := normalizeRouteToken(targetApp)
	for _, system := range profile.ExternalSystems {
		normalizedSystem := normalizeRouteToken(system)
		if normalizedSystem == "" {
			continue
		}
		if strings.Contains(normalizedPrompt, normalizedSystem) {
			score += 3
			reasons = appendReason(reasons, `external system matches "`+strings.TrimSpace(system)+`"`)
			continue
		}
		if hasTargetApp && normalizedSystem == normalizedTargetApp {
			score += 4
			reasons = appendReason(reasons, `launch target matches "`+strings.TrimSpace(system)+`"`)
		}
	}

	overlap, example := bestRoutingExampleOverlap(prompt, promptTokens, profile.ExampleRequests)
	switch {
	case overlap >= 4:
		score += 5
	case overlap >= 3:
		score += 4
	case overlap >= 2:
		score += 2
	}
	if overlap >= 2 && example != "" {
		reasons = appendReason(reasons, `example request overlaps "`+example+`"`)
	}

	return score, reasons
}

func bestRoutingExampleOverlap(prompt string, promptTokens []string, examples []string) (int, string) {
	normalizedPrompt := normalizeRouteToken(prompt)
	bestOverlap := 0
	bestExample := ""

	for _, example := range examples {
		normalizedExample := normalizeRouteToken(example)
		if normalizedExample == "" {
			continue
		}

		overlap := signalTokenOverlap(promptTokens, tokenizePrompt(example))
		switch {
		case normalizedExample == normalizedPrompt:
			overlap = 5
		case strings.Contains(normalizedPrompt, normalizedExample), strings.Contains(normalizedExample, normalizedPrompt):
			if overlap < 4 {
				overlap = 4
			}
		}

		if overlap > bestOverlap {
			bestOverlap = overlap
			bestExample = strings.TrimSpace(example)
		}
	}

	return bestOverlap, bestExample
}

func signalTokenOverlap(left, right []string) int {
	if len(left) == 0 || len(right) == 0 {
		return 0
	}

	leftSet := make(map[string]struct{}, len(left))
	for _, token := range left {
		if !isSignalPromptToken(token) {
			continue
		}
		leftSet[token] = struct{}{}
	}
	if len(leftSet) == 0 {
		return 0
	}

	seen := make(map[string]struct{}, len(right))
	overlap := 0
	for _, token := range right {
		if !isSignalPromptToken(token) {
			continue
		}
		if _, ok := seen[token]; ok {
			continue
		}
		if _, ok := leftSet[token]; ok {
			overlap++
			seen[token] = struct{}{}
		}
	}

	return overlap
}

func extractNormalizedMCPServerNames(ag *resolvedRouteAgent) []string {
	if ag == nil || len(ag.MCPServers) == 0 {
		return []string{}
	}

	servers := make([]string, 0, len(ag.MCPServers))
	for _, name := range ag.MCPServers {
		logicalName := name
		if _, serverName, _, ok := workspace.ParseRuntimeMCPServerName(name); ok {
			logicalName = serverName
		}
		normalized := normalizeRouteToken(strings.ReplaceAll(logicalName, "_", "-"))
		if normalized == "" {
			continue
		}
		servers = append(servers, normalized)
	}
	return servers
}

func appendReason(reasons []string, reason string) []string {
	if reason == "" {
		return reasons
	}
	for _, existing := range reasons {
		if existing == reason {
			return reasons
		}
	}
	if len(reasons) >= 3 {
		return reasons
	}
	return append(reasons, reason)
}

func containsNormalized(values []string, value string) bool {
	target := normalizeRouteToken(value)
	for _, item := range values {
		if normalizeRouteToken(item) == target {
			return true
		}
	}
	return false
}

func normalizeRouteToken(value string) string {
	return strings.ToLower(strings.TrimSpace(value))
}

func tokenizePrompt(prompt string) []string {
	seen := map[string]bool{}
	tokens := make([]string, 0)

	for _, token := range strings.FieldsFunc(normalizeRouteToken(prompt), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	}) {
		if token == "" || seen[token] {
			continue
		}
		seen[token] = true
		tokens = append(tokens, token)
	}

	return tokens
}

func normalizeHomeAssistantRouteContext(context *HomeAssistantRouteContext) normalizedHomeAssistantRouteContext {
	if context == nil {
		return normalizedHomeAssistantRouteContext{}
	}
	surface := normalizeRouteToken(context.Surface)
	// A tab opened before the workspace canvas was retired still reports that
	// surface; every workspace page left is a workspace_detail. chathttp's
	// normalizeChatRouteContext does the same.
	if surface == "workspace_canvas" {
		surface = "workspace_detail"
	}
	return normalizedHomeAssistantRouteContext{
		Surface:     surface,
		PagePath:    normalizeRouteToken(context.PagePath),
		WorkspaceID: strings.TrimSpace(context.WorkspaceID),
		TaskID:      strings.TrimSpace(context.TaskID),
		SessionID:   strings.TrimSpace(context.SessionID),
		Origin:      normalizeRouteToken(context.Origin),
	}
}

func (c normalizedHomeAssistantRouteContext) hasWorkspaceContext() bool {
	if strings.TrimSpace(c.WorkspaceID) != "" {
		return true
	}
	return c.hasWorkspaceSurfaceContext()
}

func (c normalizedHomeAssistantRouteContext) hasWorkspaceSurfaceContext() bool {
	if strings.HasPrefix(c.PagePath, "/workspaces/") {
		return true
	}
	return c.Surface == "workspace" || c.Surface == "workspace_detail" || c.Surface == "workspace_task"
}

func determineRouteModeAndTargetSurface(intent homeAssistantIntent, intentVariant string, context normalizedHomeAssistantRouteContext, workspaceRecommended bool) (string, string) {
	if intent.Key == homeAssistantAppIntrospectionIntent.Key || intent.Key == homeAssistantAppNavigationIntent.Key {
		return homeAssistantRouteModeInline, "current"
	}
	if intent.Key == homeAssistantUtilityIntent.Key {
		return "utility_direct", "current"
	}
	if intent.Key == homeAssistantWorkspaceCreateIntent.Key {
		return "workspace_task", "workspace"
	}
	if intent.Key == homeAssistantCalendarIntent.Key && intentVariant == "workspace_schedule" && context.hasWorkspaceContext() {
		return "workspace_task", "workspace"
	}
	if intent.Key == homeAssistantCalendarIntent.Key {
		return "specialist_handoff", "chat"
	}
	if intent.Key == homeAssistantAppLaunchIntent.Key {
		return "specialist_handoff", "chat"
	}
	if context.hasWorkspaceContext() {
		return "workspace_task", "workspace"
	}
	if workspaceRecommended {
		return "workspace_task", "workspace"
	}
	return "specialist_handoff", "chat"
}

func determineRoutingPolicy(
	intent homeAssistantIntent,
	intentVariant string,
	routeMode string,
	targetSurface string,
	context normalizedHomeAssistantRouteContext,
) string {
	if routeMode == "workspace_task" && targetSurface == "workspace" {
		return homeAssistantPolicyAssistantOnly
	}

	switch intent.Key {
	case homeAssistantAppIntrospectionIntent.Key, homeAssistantAppNavigationIntent.Key:
		return homeAssistantPolicyAssistantOnly
	case homeAssistantUtilityIntent.Key, homeAssistantWorkspaceCreateIntent.Key:
		return homeAssistantPolicyAssistantOnly
	case homeAssistantEmailIntent.Key, homeAssistantAppLaunchIntent.Key:
		return homeAssistantPolicySpecialistRequired
	case homeAssistantCalendarIntent.Key:
		if intentVariant == "workspace_schedule" && context.hasWorkspaceContext() {
			return homeAssistantPolicyAssistantOnly
		}
		return homeAssistantPolicySpecialistRequired
	default:
		return homeAssistantPolicyAssistantPreferred
	}
}

func determineHomeAssistantContextMode(routeMode string) string {
	switch strings.TrimSpace(routeMode) {
	case "workspace_task":
		return homeAssistantContextWorkspace
	default:
		return homeAssistantContextDirect
	}
}

func determineHomeAssistantHandoffPolicy(intent homeAssistantIntent, intentVariant string) string {
	switch intent.Key {
	case homeAssistantUtilityIntent.Key:
		return homeAssistantHandoffTool
	case homeAssistantEmailIntent.Key, homeAssistantAppLaunchIntent.Key:
		return homeAssistantHandoffSpecialist
	case homeAssistantCalendarIntent.Key:
		if intentVariant != "workspace_schedule" {
			return homeAssistantHandoffSpecialist
		}
	}
	return homeAssistantHandoffAssistant
}

func shouldRecommendWorkspace(prompt string, intent homeAssistantIntent) bool {
	if intent.Key != homeAssistantDefaultIntent.Key {
		return false
	}
	if _, ok := parseHomeAssistantAppLaunchPrompt(prompt); ok {
		return false
	}

	normalized := normalizeRouteToken(prompt)
	if normalized == "" {
		return false
	}

	hasBuildVerb := promptContainsAnyRoutePhrase(normalized, homeAssistantComplexProjectBuildVerbs)
	hasProjectTarget := promptContainsAnyRoutePhrase(normalized, homeAssistantComplexProjectTargets)
	if hasBuildVerb && hasProjectTarget {
		return true
	}

	complexitySignalCount := countRoutePhraseMatches(normalized, homeAssistantComplexProjectSignals)
	if hasProjectTarget && complexitySignalCount >= 1 {
		return true
	}

	tokenCount := len(tokenizePrompt(normalized))
	if hasBuildVerb && complexitySignalCount >= 1 && tokenCount >= 8 {
		return true
	}

	return false
}

func shouldClassifyWorkspaceCreate(prompt string) bool {
	normalized := normalizeRouteToken(prompt)
	if normalized == "" {
		return false
	}
	if _, ok := parseHomeAssistantAppLaunchPrompt(prompt); ok {
		return false
	}
	return strings.HasPrefix(normalized, "create workspace") ||
		strings.HasPrefix(normalized, "create a workspace") ||
		strings.HasPrefix(normalized, "create an workspace") ||
		strings.HasPrefix(normalized, "new workspace")
}

// workspaceRequestLeads open a request for a new workspace: the verbs people
// use for it besides "create" and "new", with the object forms that name a
// workspace to be made rather than an existing one ("set up the workspace
// settings" is not here).
var workspaceRequestLeads = func() []string {
	var leads []string
	for _, verb := range []string{"create", "build", "make", "set up", "setup"} {
		for _, object := range []string{"a workspace", "a new workspace", "me a workspace", "me a new workspace", "us a workspace", "us a new workspace"} {
			leads = append(leads, verb+" "+object)
		}
	}
	return leads
}()

// workspaceRequestContinuations are what may follow the word "workspace" in
// such a request: a purpose, a topic or a name. Anything else ("make a
// workspace summary", "build a workspace template") is about something that
// merely has "workspace" in its name, and stays where it went before.
var workspaceRequestContinuations = []string{"for ", "about ", "to ", "on ", "around ", "where ", "that ", "which ", "with ", "so ", "called ", "named ", "dedicated ", "focused "}

// asksForWorkspaceInOtherWords recognizes "build / make / set up a workspace
// for …", with or without a polite opening ("please", "can you", "let's").
// In the hired assistant's conversation these mean what "create a workspace
// for …" means, and are answered by the same reviewed proposal. Before this
// they were general work there, which sent a request such as "Build a
// workspace for research about a band" to the system assistant's
// implementation brief instead.
//
// Only the opening is read. The purpose that follows ("research about a
// band") is not interpreted here: it reaches the model in the user's words,
// and the model writes the proposal. A question ("how do I build a
// workspace?"), a hypothetical ("should we make a workspace?") and a negation
// do not open with one of these verbs, so they are not requests.
//
// This is not part of shouldClassifyWorkspaceCreate, which every surface
// shares: outside the assistant's conversation the page reads "create a
// workspace …" itself before it asks for a route, so the same intent would
// lead somewhere else there.
func asksForWorkspaceInOtherWords(prompt string) bool {
	normalized := normalizeRouteToken(prompt)
	if normalized == "" {
		return false
	}
	if _, ok := parseHomeAssistantAppLaunchPrompt(prompt); ok {
		return false
	}
	text := stripCompositionPolitePrefixes(normalized)
	for _, lead := range workspaceRequestLeads {
		rest, found := strings.CutPrefix(text, lead)
		if !found {
			continue
		}
		if strings.Trim(rest, " .!") == "" {
			return true
		}
		if !strings.HasPrefix(rest, " ") {
			// "a workspaces…", "a workspace-wide…": not the word "workspace".
			continue
		}
		rest = strings.TrimLeft(rest, " ")
		for _, continuation := range workspaceRequestContinuations {
			if strings.HasPrefix(rest, continuation) {
				return true
			}
		}
	}
	return false
}

func promptContainsAnyRoutePhrase(normalizedPrompt string, phrases []string) bool {
	if normalizedPrompt == "" || len(phrases) == 0 {
		return false
	}
	for _, phrase := range phrases {
		if phrase == "" {
			continue
		}
		if containsRoutePhrase(normalizedPrompt, phrase) {
			return true
		}
	}
	return false
}

func countRoutePhraseMatches(normalizedPrompt string, phrases []string) int {
	if normalizedPrompt == "" || len(phrases) == 0 {
		return 0
	}
	count := 0
	for _, phrase := range phrases {
		if phrase == "" {
			continue
		}
		if containsRoutePhrase(normalizedPrompt, phrase) {
			count++
		}
	}
	return count
}

func containsRoutePhrase(normalizedText, phrase string) bool {
	if normalizedText == "" {
		return false
	}

	phraseTokens := tokenizePrompt(phrase)
	if len(phraseTokens) == 0 {
		return false
	}
	textTokens := tokenizePrompt(normalizedText)
	if len(textTokens) == 0 {
		return false
	}

	if len(phraseTokens) == 1 {
		for _, token := range textTokens {
			if routeTokenMatches(token, phraseTokens[0]) {
				return true
			}
		}
		return false
	}

	if len(textTokens) < len(phraseTokens) {
		return false
	}
	for i := 0; i <= len(textTokens)-len(phraseTokens); i++ {
		match := true
		for j := 0; j < len(phraseTokens); j++ {
			if !routeTokenMatches(textTokens[i+j], phraseTokens[j]) {
				match = false
				break
			}
		}
		if match {
			return true
		}
	}

	return false
}

func routeTokenMatches(textToken, phraseToken string) bool {
	if textToken == phraseToken {
		return true
	}
	if len(phraseToken) <= 3 {
		return false
	}

	textVariants := routeTokenVariants(textToken)
	phraseVariants := routeTokenVariants(phraseToken)
	for _, textVariant := range textVariants {
		for _, phraseVariant := range phraseVariants {
			if textVariant == phraseVariant {
				return true
			}
		}
	}

	return false
}

func routeTokenVariants(token string) []string {
	if token == "" {
		return nil
	}

	variants := make([]string, 0, 5)
	seen := make(map[string]struct{}, 5)
	add := func(value string) {
		value = strings.TrimSpace(value)
		if value == "" {
			return
		}
		if _, ok := seen[value]; ok {
			return
		}
		seen[value] = struct{}{}
		variants = append(variants, value)
	}

	add(token)
	if len(token) > 4 && strings.HasSuffix(token, "s") {
		add(strings.TrimSuffix(token, "s"))
	}
	if len(token) > 5 && strings.HasSuffix(token, "es") {
		add(strings.TrimSuffix(token, "es"))
	}
	if len(token) > 5 && strings.HasSuffix(token, "ed") {
		trimmed := strings.TrimSuffix(token, "ed")
		add(trimmed)
		add(trimmed + "e")
	}
	if len(token) > 6 && strings.HasSuffix(token, "ing") {
		trimmed := strings.TrimSuffix(token, "ing")
		add(trimmed)
		add(trimmed + "e")
	}

	return variants
}

func parseHomeAssistantAppLaunchPrompt(prompt string) (string, bool) {
	normalized := normalizeRouteToken(prompt)
	if normalized == "" {
		return "", false
	}

	for _, politePrefix := range []string{"please ", "can you ", "could you ", "would you ", "hey "} {
		if strings.HasPrefix(normalized, politePrefix) {
			normalized = strings.TrimSpace(strings.TrimPrefix(normalized, politePrefix))
			break
		}
	}

	prefixes := []string{"open up ", "open ", "launch ", "start ", "run "}
	target := ""
	for _, prefix := range prefixes {
		if strings.HasPrefix(normalized, prefix) {
			target = strings.TrimSpace(strings.TrimPrefix(normalized, prefix))
			break
		}
	}
	if target == "" {
		return "", false
	}

	target = strings.Trim(target, " .,!?:;\"'")
	target = strings.TrimPrefix(target, "the ")
	target = strings.TrimSuffix(target, " app")
	target = strings.TrimSuffix(target, " application")
	target = strings.TrimSpace(target)
	if target == "" {
		return "", false
	}
	if looksLikeWorkspaceArtifactTarget(target) {
		return "", false
	}

	// Skip obvious URL/path-like targets that are more likely file or web intents.
	if strings.Contains(target, "://") || strings.Contains(target, "/") || strings.Contains(target, "\\") || looksLikeWebHostTarget(target) {
		return "", false
	}

	return target, true
}

func looksLikeWorkspaceArtifactTarget(target string) bool {
	tokens := tokenizePrompt(target)
	if len(tokens) == 0 {
		return false
	}

	last := tokens[len(tokens)-1]
	switch last {
	case "note", "notes", "task", "tasks", "workspace", "workspaces", "session", "sessions":
	default:
		return false
	}

	if len(tokens) == 1 {
		return true
	}

	for _, token := range tokens[:len(tokens)-1] {
		switch token {
		case "a", "an", "the", "my", "new", "another", "separate", "this", "that":
			return true
		}
	}

	return false
}

func looksLikeWebHostTarget(target string) bool {
	candidate := strings.TrimSpace(strings.ToLower(target))
	if candidate == "" {
		return false
	}
	// Host-like targets should not be treated as desktop app names.
	if strings.ContainsAny(candidate, " \t\n\r") || !strings.Contains(candidate, ".") {
		return false
	}

	labels := strings.Split(candidate, ".")
	if len(labels) < 2 {
		return false
	}

	for _, label := range labels {
		if label == "" {
			return false
		}
		for _, r := range label {
			if !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '-' {
				return false
			}
		}
		if strings.HasPrefix(label, "-") || strings.HasSuffix(label, "-") {
			return false
		}
	}

	return len(labels[len(labels)-1]) >= 2
}
