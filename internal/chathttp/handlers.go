package chathttp

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/openai/openai-go/v3"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/awayreview"
	"github.com/johnjallday/ori-agent/internal/beeper"
	"github.com/johnjallday/ori-agent/internal/client"
	"github.com/johnjallday/ori-agent/internal/delegation"
	"github.com/johnjallday/ori-agent/internal/fileparser"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/mcp"
	"github.com/johnjallday/ori-agent/internal/orchestration"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/resourcecatalog"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/skills"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/toolapi"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/utilitytelemetry"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacemanager"
)

// Timeout constants for various operations
const (
	// ChatRequestTimeout is the maximum time allowed for a chat request to complete
	ChatRequestTimeout = 5 * time.Minute

	// ToolExecutionTimeout is the maximum time allowed for a single tool execution
	ToolExecutionTimeout = 30 * time.Second

	// ContextTimeout is the timeout for context-based operations
	ContextTimeout = 45 * time.Second

	// StreamFlushInterval is how often to flush streaming responses
	StreamFlushInterval = 100 * time.Millisecond
)

type Handler struct {
	ChatScans        awayreview.ChatSource
	writes           writeInbox
	messages         *beeper.Service // sends a message card on its press; nil sends nothing
	utilityRegistry  *UtilityToolRegistry
	utilityTelemetry *utilitytelemetry.Tracker
	settingsMu       sync.RWMutex
	browserMCPPref   string
	store            store.Store
	clientFactory    *client.Factory
	llmFactory       *llm.Factory
	commandHandler   *CommandHandler
	orchestrator     *orchestration.Orchestrator
	costTracker      *llm.CostTracker
	sessionStore     session.HybridStore
	documentsContext func(context.Context, string, string, string) string
	baseGuideContext func(context.Context, string, string, string, string) string
	guideTeacher     GuideTeacher
	// songFacts gives a Home's app assistant, inside one song's workspace, that
	// song's saved facts for each turn. The reader decides who may have them.
	songFacts                workspace.SongFactsReader
	workspaceStore           workspace.Store
	fileStore                *workspace.FileStore
	userProfileStore         userprofile.UserStore
	userProvider             userprofile.UserProvider
	reviewedMemory           workspace.ReviewedMemoryReader
	externalMemory           ExternalMemoryReader           // other agents' memory, personal assistant only (external_memory.go)
	externalMemoryGate       PersonalAssistantGate          // verifies the responding instance is that assistant
	personalAssistantProfile PersonalAssistantProfileReader // names the hired Personal Assistant for chat outside a workspace
	setup                    setupServices
	managerGuard             workspacemanager.WorkGuard
	runtimeResolver          chatRuntimeResolver
	defaultModel             func() (provider, model string) // Ori's default model, for an agent with none (SetDefaultModel)
	projectLibraryEvidence   func(projectlibrary.Scope, *workspace.Workspace) bool
	managerStudioSetup       func(*workspace.Workspace) string
	homeSheet                func(projectlibrary.Scope) bool
	homeTagsField            func(projectlibrary.Scope) string // the lead's untagged-songs line (SetHomeTagsField)
	homeFiller               func() HomeFiller
	resourceCatalogs         func() *resourcecatalog.Service
	recentProjects           recentManagerProjection
	toolCallStore            session.ToolCallStore
	calendarOpsPreference    chatCalendarOpsPreference
	backupAdvisorReader      backupAdvisorReader
	workspaceProtection      workspaceProtectionReader
	folderWelcome            folderWelcomeReader
	hireLooks                hireLookReader

	// Project-template tool dependencies (optional; see SetProjectTemplateDeps)
	templatesRootResolver   func() string
	projectTemplateResolver func(string) (projecttemplates.Template, error)
	projectTemplateCatalog  func() ([]projecttemplates.Template, error)
	workspaceEventBus       *workspace.EventBus

	// mailboxAccess, when set, enables the read-only Personal HQ mail tools for
	// authorized agents in chat (see SetMailboxAccess).
	mailboxAccess MailboxAccess
	// mailDrafter, when set, enables the mail_draft_reply tool in chat.
	mailDrafter MailDrafter
	// hqVisibility supplies the live read-only dependencies for Personal HQ
	// cross-workspace tools. It remains unset on minimal/test handlers, which
	// keeps those optional tools hidden.
	hqVisibility HQVisibilityDeps
	evolutionSvc interface {
		AwardMessageXP(agentName string, tokenCount int, userMessage string) error
	}
	skillsManager interface {
		GetSkill(string, string) (*skills.Skill, bool, error)
		ListSkills(string) ([]skills.Skill, error)
		ListEnabledSkillsWithPrompts(string) ([]skills.Skill, error)
	}
	mcpRegistry interface {
		GetToolsForServer(string) ([]toolapi.Tool, error)
		GetAllTools() []toolapi.Tool
		StartServer(string) error
	}
	mcpConfigManager interface {
		GetServer(name string) (*mcp.ServerConfig, error)
	}
}

func NewHandler(store store.Store, clientFactory *client.Factory) *Handler {
	return &Handler{
		store:            store,
		clientFactory:    clientFactory,
		llmFactory:       nil,
		commandHandler:   NewCommandHandler(store),
		utilityRegistry:  NewDefaultUtilityToolRegistry(),
		utilityTelemetry: utilitytelemetry.NewTracker(200),
		browserMCPPref:   "auto",
	}
}

// writeJSONResponse writes a JSON response and logs errors if encoding fails
func writeJSONResponse(w http.ResponseWriter, data any) {
	orihttp.WriteJSON(w, data)
}

// SetSongFactsReader supplies the reader that gives a Home's app assistant the
// saved facts of the one song it is working in (assistant-reads-projects FR41).
func (h *Handler) SetSongFactsReader(reader workspace.SongFactsReader) {
	h.songFacts = reader
}

// songFactsPromptSection is the facts section for one chat turn: built from
// what is saved at this moment, appended to the turn's runtime prompt and never
// written into the conversation, so a switch turned off means the next turn has
// none (FR43). The reader answers only for the Home's app assistant inside one
// of that Home's songs; for everyone else it is empty.
func (h *Handler) songFactsPromptSection(ctx context.Context, workspaceID, agentName string) string {
	if h == nil || h.songFacts == nil || strings.TrimSpace(workspaceID) == "" || strings.TrimSpace(agentName) == "" {
		return ""
	}
	section := strings.TrimSpace(h.songFacts.SongFacts(ctx, workspaceID, agentName))
	if section != "" {
		// Sizes only, like the ticket path: no song name, track or path is logged.
		logger.Info("Chat prompt carries song facts", logger.Fields{"workspace_id": workspaceID, "agent": agentName, "bytes": len(section)})
	}
	return section
}

// SetLLMFactory sets the LLM factory
func (h *Handler) SetLLMFactory(factory *llm.Factory) {
	h.llmFactory = factory
}

// SetOrchestrator sets the orchestrator
func (h *Handler) SetOrchestrator(orch *orchestration.Orchestrator) {
	h.orchestrator = orch
}

// SetCostTracker sets the cost tracker
func (h *Handler) SetCostTracker(tracker *llm.CostTracker) {
	h.costTracker = tracker
}

// SetMCPRegistry sets the MCP registry
func (h *Handler) SetMCPRegistry(registry interface {
	GetToolsForServer(string) ([]toolapi.Tool, error)
	GetAllTools() []toolapi.Tool
	StartServer(string) error
}) {
	h.mcpRegistry = registry
}

// SetMCPConfigManager sets the MCP config manager used for global MCP templates.
func (h *Handler) SetMCPConfigManager(manager interface {
	GetServer(name string) (*mcp.ServerConfig, error)
}) {
	h.mcpConfigManager = manager
}

// SetWorkspaceStore sets the workspace store for workspace commands
func (h *Handler) SetWorkspaceStore(ws workspace.Store) {
	h.workspaceStore = ws
	h.commandHandler.SetWorkspaceStore(ws)
}

// SetFileStore sets the folder-based workspace store for syncing notes to disk.
func (h *Handler) SetFileStore(fs *workspace.FileStore) {
	h.fileStore = fs
}

// SetHQVisibilityDeps wires the live read-only inputs used when workspace chat
// is on a designated Personal HQ. The closures are resolved only when a tool
// runs so builder ordering cannot leave a stale store behind.
func (h *Handler) SetHQVisibilityDeps(deps HQVisibilityDeps) {
	if h == nil {
		return
	}
	h.hqVisibility = deps
}

// SetMailboxAccess wires the Personal HQ mailbox access boundary so authorized
// agents get the read-only mail tools in chat.
func (h *Handler) SetMailboxAccess(access MailboxAccess) {
	h.mailboxAccess = access
}

// SetMailDrafter wires the reply-drafting capability (mail_draft_reply) in chat.
func (h *Handler) SetMailDrafter(drafter MailDrafter) {
	h.mailDrafter = drafter
}

func (h *Handler) SetUserProfileDeps(store userprofile.UserStore, provider userprofile.UserProvider) {
	h.userProfileStore = store
	if provider == nil {
		provider = userprofile.LocalUserProvider{}
	}
	h.userProvider = provider
}

// SetProjectTemplateDeps enables the workspace project-template tools for
// chats: a resolver for the templates library directory and the event bus
// used to publish project.created.
func (h *Handler) SetProjectTemplateDeps(templatesRootResolver func() string, eventBus *workspace.EventBus) {
	h.templatesRootResolver = templatesRootResolver
	h.workspaceEventBus = eventBus
}

// SetProjectTemplateCatalog supplies the same effective built-in/user/plugin/
// variant resolver used by browser creation. Agent tools never fall back to a
// similarly named library folder when this owner-aware resolver refuses.
func (h *Handler) SetProjectTemplateCatalog(resolve func(string) (projecttemplates.Template, error), list func() ([]projecttemplates.Template, error)) {
	h.projectTemplateResolver = resolve
	h.projectTemplateCatalog = list
}

// publishMessageSent emits a message.sent event when the user sends a chat
// message. It is used by the onboarding progression detector to complete the
// Tier 1 "first contact" quest, and by the City Economy to credit Craft (FR5).
// No-op when the event bus is not configured.
//
// The message itself is never put on the bus — events land in a shared
// thousand-entry history ring that anything can read. What travels instead is a
// fingerprint: enough for the economy to notice the same message sent twice in a
// row and decline to pay for it (FR6), and useless for reconstructing what was
// said.
func (h *Handler) publishMessageSent(workspaceID, agentName, message string) {
	if h == nil || h.workspaceEventBus == nil {
		return
	}
	h.workspaceEventBus.Publish(workspace.Event{
		Type:        workspace.EventMessageSent,
		WorkspaceID: strings.TrimSpace(workspaceID),
		Source:      "chat",
		Data: map[string]any{
			"agent":               strings.TrimSpace(agentName),
			"message_fingerprint": messageFingerprint(message),
		},
	})
}

// messageFingerprint reduces a message to a one-way digest of its normalized
// text. Normalizing first (lowercase, collapsed whitespace) means a message
// retyped with different spacing still reads as the same message.
func messageFingerprint(message string) string {
	normalized := strings.Join(strings.Fields(strings.ToLower(strings.TrimSpace(message))), " ")
	if normalized == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(normalized))
	return hex.EncodeToString(sum[:])
}

// SetAdmissionGate configures reset ownership for detached chat commands.
func (h *Handler) SetAdmissionGate(gate *resetstate.WorkGate) {
	h.commandHandler.SetAdmissionGate(gate)
}

// SetShutdownFunc sets the shutdown function for the /exit command
func (h *Handler) SetShutdownFunc(fn func()) {
	h.commandHandler.SetShutdownFunc(fn)
}

// SetSessionStore sets the session store for storing chat messages
func (h *Handler) SetSessionStore(store session.HybridStore) {
	h.sessionStore = store
}

// SetToolCallStore sets the tool call store for storing tool execution data
func (h *Handler) SetToolCallStore(store session.ToolCallStore) {
	h.toolCallStore = store
}

// SetEvolutionService configures agent/assistant XP tracking.
func (h *Handler) SetEvolutionService(service interface {
	AwardMessageXP(agentName string, tokenCount int, userMessage string) error
}) {
	h.evolutionSvc = service
}

// SetSkillsManager sets the skills manager for chat commands and skill execution
func (h *Handler) SetSkillsManager(manager interface {
	GetSkill(string, string) (*skills.Skill, bool, error)
	ListSkills(string) ([]skills.Skill, error)
	ListEnabledSkillsWithPrompts(string) ([]skills.Skill, error)
}) {
	h.skillsManager = manager
	h.commandHandler.SetSkillsManager(manager)
}

// SetUtilityToolRegistry sets the native utility tool registry used by chat routing.
func (h *Handler) SetUtilityToolRegistry(registry *UtilityToolRegistry) {
	h.utilityRegistry = registry
}

// SetBrowserMCPPreference configures preferred MCP browser connector ordering.
func (h *Handler) SetBrowserMCPPreference(preference string) {
	if h == nil {
		return
	}
	pref := normalizeBrowserMCPPreference(preference)
	h.settingsMu.Lock()
	h.browserMCPPref = pref
	h.settingsMu.Unlock()
}

func (h *Handler) getBrowserMCPPreference() string {
	if h == nil {
		return "auto"
	}
	h.settingsMu.RLock()
	defer h.settingsMu.RUnlock()
	return normalizeBrowserMCPPreference(h.browserMCPPref)
}

// SetUtilityTelemetry sets the utility telemetry tracker.
func (h *Handler) SetUtilityTelemetry(tracker *utilitytelemetry.Tracker) {
	h.utilityTelemetry = tracker
}

// UtilityTelemetry returns the utility telemetry tracker.
func (h *Handler) UtilityTelemetry() *utilitytelemetry.Tracker {
	return h.utilityTelemetry
}

// storeToolCall stores a tool call record for analysis
func (h *Handler) storeToolCall(ctx context.Context, sessionID, messageID, toolName, arguments, result, errorMsg string, durationMs int) {
	if h.toolCallStore == nil || sessionID == "" {
		return
	}

	tc := &session.ToolCall{
		MessageID:  messageID,
		SessionID:  sessionID,
		ToolName:   toolName,
		Arguments:  arguments,
		Result:     result,
		Error:      errorMsg,
		DurationMs: durationMs,
	}

	if err := h.toolCallStore.AddToolCall(ctx, tc); err != nil {
		logger.Warn("Failed to store tool call", logger.Fields{
			"session_id": sessionID,
			"tool_name":  toolName,
			"error":      err,
		})
	}
}

// storeMessageInSession stores a message in the session if session ID is provided
func (h *Handler) storeMessageInSession(ctx context.Context, sessionID, role, content string) {
	if h.sessionStore == nil || sessionID == "" {
		return
	}

	msg := &session.Message{
		Role:    session.MessageRole(role),
		Content: content,
	}

	if err := h.sessionStore.AddMessage(ctx, sessionID, msg); err != nil {
		logger.Warn("Failed to store message in session", logger.Fields{
			"session_id": sessionID,
			"role":       role,
			"error":      err,
		})
		return
	}
	if msg.Role == session.RoleUser {
		if turn := chatTurnOf(ctx); turn != nil && len(turn.pastedLinks) > 0 {
			if links, ok := h.sessionStore.(session.ChatPastedLinkStore); ok {
				_ = links.RecordChatPastedLinks(ctx, sessionID, msg.ID, turn.pastedLinks)
			}
		}
	}
	if msg.Role == session.RoleAssistant {
		turn := chatTurnOf(ctx)
		turn.storedReply(msg.ID)
		if turn != nil && turn.scan != nil {
			turn.scanCard = turn.scan.Bind(ctx, sessionID, msg.ID)
		}
		h.saveTurnOffer(ctx, turn, msg.ID, content)
		h.saveTurnGuideUpdate(ctx, turn, msg.ID, content)
		h.saveTurnNotes(ctx, turn, sessionID, msg.ID)
	}
}

// getSessionID extracts the session ID from request header
func (h *Handler) getSessionID(r *http.Request) string {
	return r.Header.Get("X-Session-ID")
}

func (h *Handler) tryHandleUtilityDirect(
	w http.ResponseWriter,
	baseCtx context.Context,
	ag *resolvedChatAgent,
	agentName string,
	query string,
	sessionID string,
	decisionInput *UtilityRouteDecision,
	plannerDecision *types.PlannerDecision,
) bool {
	if h == nil || ag == nil || ag.Agent == nil || strings.TrimSpace(query) == "" {
		return false
	}

	decision := UtilityRouteDecision{}
	if decisionInput != nil {
		decision = *decisionInput
	} else {
		decision = classifyUtilityRoute(query)
	}
	if decision.Mode != UtilityRouteDirect || strings.TrimSpace(decision.ToolName) == "" {
		return false
	}
	if !isUtilityToolAllowedForAgent(ag.Agent, decision.ToolName) {
		responseText := disallowedUtilityToolMessage(decision.ToolName)
		ag.Messages = append(ag.Messages, openai.UserMessage(query))
		ag.Messages = append(ag.Messages, openai.AssistantMessage(responseText))
		_ = h.persistAgent(agentName, ag)

		h.storeMessageInSession(baseCtx, sessionID, "user", query)
		h.storeMessageInSession(baseCtx, sessionID, "assistant", responseText)

		receipt := buildActionReceipt(
			"utility_direct",
			"Blocked utility tool call",
			"utility tool disabled by agent policy",
			decision.ToolName,
			decision.ToolArgs,
			responseText,
			0,
			false,
			"tool disabled by agent policy",
		)
		writeJSONResponse(w, attachPlannerDecision(attachActionReceipts(attachRouteMetadata(map[string]any{
			"response": responseText,
			"success":  false,
			"error":    "tool disabled by agent policy",
		}, chatRouteMetadata{
			Mode:     string(decision.Mode),
			ToolName: decision.ToolName,
			Reason:   "utility tool disabled by agent policy",
		}), []ActionReceipt{receipt}), plannerDecision))
		return true
	}

	if h.utilityTelemetry != nil {
		h.utilityTelemetry.RecordRouteDecision(string(decision.Mode), decision.Reason)
	}

	tool, found := h.findTool(ag, decision.ToolName)
	if !found || tool == nil {
		if strings.EqualFold(strings.TrimSpace(decision.ToolName), "browser") {
			responseText := "I couldn't find an available browser tool for this agent. Attach/configure Playwright (or another browser MCP) and try again."
			ag.Messages = append(ag.Messages, openai.UserMessage(query))
			ag.Messages = append(ag.Messages, openai.AssistantMessage(responseText))
			_ = h.persistAgent(agentName, ag)

			h.storeMessageInSession(baseCtx, sessionID, "user", query)
			h.storeMessageInSession(baseCtx, sessionID, "assistant", responseText)

			receipt := buildActionReceipt(
				"utility_direct",
				"Browser tool unavailable",
				"no compatible browser tool was available",
				decision.ToolName,
				decision.ToolArgs,
				responseText,
				0,
				false,
				"browser tool unavailable",
			)
			writeJSONResponse(w, attachPlannerDecision(attachActionReceipts(attachRouteMetadata(map[string]any{
				"response": responseText,
				"success":  false,
				"error":    "browser tool unavailable",
			}, chatRouteMetadata{
				Mode:     string(decision.Mode),
				ToolName: decision.ToolName,
				Reason:   "no compatible browser tool was available",
			}), []ActionReceipt{receipt}), plannerDecision))
			return true
		}
		if h.utilityTelemetry != nil {
			h.utilityTelemetry.RecordDelegationEvent(routeModeAssistantChat, "utility tool missing; fallback to chat", agentName)
		}
		return false
	}

	start := time.Now()
	if h.utilityTelemetry != nil {
		h.utilityTelemetry.RecordToolInvocation(decision.ToolName, "")
	}
	toolArgs := decision.ToolArgs
	var rawResult string
	var err error
	if strings.EqualFold(strings.TrimSpace(decision.ToolName), "browser") {
		if adapted, adaptErr := adaptBrowserToolArgsForDefinition(tool.Definition().Name, decision.ToolArgs); adaptErr != nil {
			err = adaptErr
		} else {
			toolArgs = adapted
		}
	}
	if err == nil {
		var proposal *writeProposal
		proposal, toolArgs, err = h.inspectChatCall(baseCtx, ag, tool, toolArgs, sessionID, true)
		if err == nil && proposal != nil {
			proposal.requested = decision.ToolName
			h.storeMessageInSession(baseCtx, sessionID, "user", query)
			batch := ExecuteToolCallsResult{waiting: &waitingWrites{calls: []writeProposal{*proposal}}, Results: []ToolCallResult{{Function: decision.ToolName, Args: toolArgs}}}
			h.showWriteCard(w, baseCtx, ag.route, agentName, sessionID, batch, func(w http.ResponseWriter, ctx context.Context, done ExecuteToolCallsResult) {
				result := done.Results[0]
				reply := result.Result
				if result.Success {
					reply = formatUtilityDirectResponse(decision.ToolName, reply)
				}
				h.storeMessageInSession(ctx, sessionID, "assistant", reply)
				writeJSONResponse(w, attachRouteMetadata(map[string]any{"response": reply, "success": result.Success, "toolCalls": done.Results}, chatRouteMetadata{Mode: string(decision.Mode), ToolName: decision.ToolName}))
			})
			return true
		}
	}
	allowed := err == nil
	if allowed {
		toolCtx, toolCancel := context.WithTimeout(baseCtx, ToolExecutionTimeout)
		rawResult, err = ExecuteToolWithFiles(toolCtx, tool, decision.ToolName, toolArgs, nil)
		toolCancel()
	}
	if allowed && err != nil && strings.EqualFold(strings.TrimSpace(decision.ToolName), "browser") {
		if openURL, canRecover := extractBrowserOpenURLFromArgs(toolArgs); canRecover && isTransientBrowserNavigationError(err) {
			logger.Warn("Browser navigation hit transient context error; retrying once", logger.Fields{
				"tool": decision.ToolName,
				"url":  openURL,
				"err":  err.Error(),
			})
			retryCtx, retryCancel := context.WithTimeout(baseCtx, ToolExecutionTimeout)
			retryResult, retryErr := ExecuteToolWithFiles(retryCtx, tool, decision.ToolName, toolArgs, nil)
			retryCancel()
			if retryErr == nil {
				rawResult = retryResult
				err = nil
			} else {
				if recovered, recoveredResult := maybeRecoverBrowserNavigationResult(decision.ToolName, toolArgs, retryErr); recovered {
					rawResult = recoveredResult
					err = nil
				} else {
					err = retryErr
				}
			}
		}
	}

	duration := time.Since(start)
	providerName := inferUtilityProvider(decision.ToolName, rawResult)
	if h.utilityTelemetry != nil {
		errText := ""
		if err != nil {
			errText = err.Error()
		}
		h.utilityTelemetry.RecordToolResult(decision.ToolName, providerName, err == nil, duration, errText)
	}

	responseText := ""
	success := err == nil
	if err != nil {
		responseText = formatUtilityDirectError(decision.ToolName, err)
	} else {
		responseText = formatUtilityDirectResponse(decision.ToolName, rawResult)
	}
	if strings.TrimSpace(responseText) == "" {
		responseText = "I completed the utility request."
	}

	ag.Messages = append(ag.Messages, openai.UserMessage(query))
	ag.Messages = append(ag.Messages, openai.AssistantMessage(responseText))
	_ = h.persistAgent(agentName, ag)

	h.storeMessageInSession(baseCtx, sessionID, "user", query)
	h.storeMessageInSession(baseCtx, sessionID, "assistant", responseText)

	errorText := ""
	if err != nil {
		errorText = err.Error()
	}
	receipt := buildActionReceipt(
		"utility_direct",
		"Executed utility tool",
		decision.Reason,
		decision.ToolName,
		toolArgs,
		rawResult,
		duration.Milliseconds(),
		success,
		errorText,
	)
	payload := attachActionReceipts(attachRouteMetadata(map[string]any{
		"response":  responseText,
		"tool_args": toolArgs,
		"success":   success,
		"toolCalls": []map[string]string{
			{
				"function": decision.ToolName,
				"args":     toolArgs,
				"result":   rawResult,
			},
		},
	}, chatRouteMetadata{
		Mode:      string(decision.Mode),
		ToolName:  decision.ToolName,
		Provider:  providerName,
		Reason:    decision.Reason,
		ToolCount: 1,
	}), []ActionReceipt{receipt})
	if err != nil {
		payload["error"] = err.Error()
	} else {
		// A successful answer is an ordinary reply; a failed one stays an
		// error row the drawer offers nothing on.
		payload = attachReplyRecord(baseCtx, payload)
	}
	writeJSONResponse(w, attachPlannerDecision(payload, plannerDecision))
	return true
}

// findTool searches for a tool by name in both plugins and MCP servers.
// If the plugin is not yet loaded, it will be loaded lazily on first use.
func (h *Handler) findTool(ag *resolvedChatAgent, toolName string) (toolapi.Tool, bool) {
	if ag == nil || ag.Agent == nil || !isUtilityToolAllowedForAgent(ag.Agent, toolName) {
		return nil, false
	}

	if p := ag.WorkspaceTools; p.usedRecentChatView() {
		// A model can join a matching song's saved next step, not turn a
		// shared observation into a note, proposal, Ticket, or external call.
		switch toolName {
		case "home_library_detail":
			return p.recentChat.forMatchedEntry(p.libraryDetailTool()), true
		case "home_library_sessions":
			return p.recentChat.forMatchedEntry(p.librarySessionsTool()), true
		default:
			return nil, false
		}
	}
	if shouldPreferMCPToolOverUtility(toolName) {
		if mcpTool, ok := h.findMCPToolByName(ag, toolName); ok {
			return mcpTool, true
		}
		if shouldSuppressUtilityToolForAgent(ag, toolName) {
			return nil, false
		}
	}

	// Native utility tools are checked first to prioritize accurate daily utility behavior.
	if h.utilityRegistry != nil {
		if tool, ok := h.utilityRegistry.GetTool(toolName); ok {
			return tool, true
		}
	}

	// Check workspace-scoped tools (notes, tasks, sessions, files, directories)
	if ag.WorkspaceTools != nil {
		for _, wt := range ag.WorkspaceTools.Tools() {
			if wt.Definition().Name == toolName {
				return wt, true
			}
		}
	}

	// Check MCP tools.
	if mcpTool, ok := h.findMCPToolByName(ag, toolName); ok {
		return mcpTool, true
	}

	return nil, false
}

func (h *Handler) findMCPToolByName(ag *resolvedChatAgent, toolName string) (toolapi.Tool, bool) {
	if h == nil || h.mcpRegistry == nil || ag == nil || len(ag.MCPServers) == 0 {
		return nil, false
	}
	target := strings.TrimSpace(toolName)
	if target == "" {
		return nil, false
	}
	candidateNames := mcpToolNameCandidates(target)
	serverNames := prioritizeMCPServersForTool(ag.MCPServers, target, h.getBrowserMCPPreference())
	for _, serverName := range serverNames {
		mcpTools, err := h.getMCPToolsForServer(serverName)
		if err != nil {
			continue
		}
		mcpTools = filterAllowedMCPTools(mcpTools, ag.MCPToolAllowlist, serverName)
		mcpTools = applyMCPRepoScope(mcpTools, ag.MCPRepoScope, serverName)
		for _, mcpTool := range mcpTools {
			defName := strings.TrimSpace(mcpTool.Definition().Name)
			for _, candidate := range candidateNames {
				if defName == candidate {
					return &connectedChatTool{Tool: mcpTool, runtime: serverName}, true
				}
			}
		}
	}
	return nil, false
}

func mcpToolNameCandidates(target string) []string {
	trimmed := strings.TrimSpace(target)
	if strings.EqualFold(trimmed, "browser") {
		return []string{"browser", "browser_navigate"}
	}
	return []string{trimmed}
}

func prioritizeMCPServersForTool(serverNames []string, toolName, browserPreference string) []string {
	if len(serverNames) == 0 {
		return []string{}
	}

	normalizedTool := strings.ToLower(strings.TrimSpace(toolName))
	if normalizedTool != "browser" {
		out := make([]string, 0, len(serverNames))
		for _, serverName := range serverNames {
			name := strings.TrimSpace(serverName)
			if name == "" {
				continue
			}
			out = append(out, name)
		}
		return out
	}

	out := make([]string, 0, len(serverNames))
	seen := make(map[string]bool)

	appendByName := func(target string) {
		for _, serverName := range serverNames {
			name := strings.TrimSpace(serverName)
			if name == "" {
				continue
			}
			key := normalizeLogicalMCPServerName(name)
			if seen[key] {
				continue
			}
			if key == target {
				seen[key] = true
				out = append(out, name)
			}
		}
	}

	for _, preferredServer := range browserMCPPriorityOrder(browserPreference) {
		appendByName(preferredServer)
	}

	for _, serverName := range serverNames {
		name := strings.TrimSpace(serverName)
		if name == "" {
			continue
		}
		key := normalizeLogicalMCPServerName(name)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, name)
	}

	return out
}

func browserMCPPriorityOrder(preference string) []string {
	switch normalizeBrowserMCPPreference(preference) {
	case "browserbase":
		return []string{"browserbase", "playwright", "puppeteer"}
	case "puppeteer":
		return []string{"puppeteer", "playwright", "browserbase"}
	default:
		// Auto and explicit Playwright both prioritize Playwright first.
		return []string{"playwright", "browserbase", "puppeteer"}
	}
}

func normalizeBrowserMCPPreference(preference string) string {
	switch strings.ToLower(strings.TrimSpace(preference)) {
	case "playwright", "browserbase", "puppeteer":
		return strings.ToLower(strings.TrimSpace(preference))
	default:
		return "auto"
	}
}

func adaptBrowserToolArgsForDefinition(definitionName, rawArgs string) (string, error) {
	name := strings.ToLower(strings.TrimSpace(definitionName))
	if name == "" || name == "browser" {
		return rawArgs, nil
	}
	if name != "browser_navigate" {
		return rawArgs, nil
	}

	req := BrowserRequest{}
	if err := json.Unmarshal([]byte(rawArgs), &req); err != nil {
		var direct map[string]any
		if err2 := json.Unmarshal([]byte(rawArgs), &direct); err2 == nil {
			if url, ok := direct["url"].(string); ok && strings.TrimSpace(url) != "" {
				payload, _ := json.Marshal(map[string]string{"url": normalizeBrowserOpenTargetURL(url)})
				return string(payload), nil
			}
		}
		return "", fmt.Errorf("%w: invalid browser arguments", ErrUtilityInvalidInput)
	}

	action := strings.ToLower(strings.TrimSpace(req.Action))
	if action == "" {
		action = "open_url"
	}
	if action != "open_url" {
		return "", fmt.Errorf("%w: this browser connector supports open_url for direct open commands", ErrUtilityInvalidInput)
	}
	if strings.TrimSpace(req.URL) == "" {
		return "", fmt.Errorf("%w: url is required", ErrUtilityInvalidInput)
	}

	payload, _ := json.Marshal(map[string]string{"url": normalizeBrowserOpenTargetURL(req.URL)})
	return string(payload), nil
}

func extractBrowserOpenURLFromArgs(rawArgs string) (string, bool) {
	trimmed := strings.TrimSpace(rawArgs)
	if trimmed == "" {
		return "", false
	}

	var req BrowserRequest
	if err := json.Unmarshal([]byte(trimmed), &req); err == nil {
		action := strings.ToLower(strings.TrimSpace(req.Action))
		if action == "" {
			action = "open_url"
		}
		urlValue := strings.TrimSpace(req.URL)
		if action == "open_url" && urlValue != "" {
			return urlValue, true
		}
	}

	var direct struct {
		Action string `json:"action"`
		URL    string `json:"url"`
	}
	if err := json.Unmarshal([]byte(trimmed), &direct); err != nil {
		return "", false
	}
	action := strings.ToLower(strings.TrimSpace(direct.Action))
	if action == "" {
		action = "open_url"
	}
	urlValue := strings.TrimSpace(direct.URL)
	if action != "open_url" || urlValue == "" {
		return "", false
	}
	return urlValue, true
}

func isTransientBrowserNavigationError(err error) bool {
	if err == nil {
		return false
	}
	text := strings.ToLower(strings.TrimSpace(err.Error()))
	if text == "" {
		return false
	}
	markers := []string{
		"execution context was destroyed",
		"most likely because of a navigation",
		"cannot find context with specified id",
		"navigating frame was detached",
	}
	for _, marker := range markers {
		if strings.Contains(text, marker) {
			return true
		}
	}
	return false
}

func maybeRecoverBrowserNavigationResult(toolName, toolArgs string, callErr error) (bool, string) {
	if !strings.EqualFold(strings.TrimSpace(toolName), "browser") {
		return false, ""
	}
	if !isTransientBrowserNavigationError(callErr) {
		return false, ""
	}
	openURL, ok := extractBrowserOpenURLFromArgs(toolArgs)
	if !ok {
		return false, ""
	}

	logger.Warn("Recovering browser open_url as successful after transient navigation context error", logger.Fields{
		"tool": toolName,
		"url":  openURL,
		"err":  callErr.Error(),
	})

	result := BrowserResponse{
		Action:  "open_url",
		Success: true,
		Result:  fmt.Sprintf("Opened %s. Navigation completed, but the browser connector reported a transient context reset.", openURL),
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		return false, ""
	}
	return true, string(encoded)
}

func shouldPreferMCPToolOverUtility(toolName string) bool {
	switch strings.ToLower(strings.TrimSpace(toolName)) {
	case "browser", "web_search", "web_fetch":
		return true
	default:
		return false
	}
}

func shouldSuppressUtilityToolForAgent(ag *resolvedChatAgent, toolName string) bool {
	if ag == nil {
		return false
	}
	switch strings.ToLower(strings.TrimSpace(toolName)) {
	case "browser":
		// If a browser-control MCP is attached, avoid silently falling back to
		// the lightweight native browser utility for auth-heavy flows (e.g. Gmail).
		return hasAnyMCPServer(ag.MCPServers, []string{"playwright", "browserbase", "puppeteer"})
	default:
		return false
	}
}

// getClientForAgent returns an OpenAI client using the agent's API key if provided, otherwise the global client
func (h *Handler) getClientForAgent(ag *agent.Agent) openai.Client {
	return h.clientFactory.GetForAgent(ag)
}

// UploadedFile represents a file uploaded with a chat message
type UploadedFile struct {
	Name    string `json:"name"`
	Type    string `json:"type"`
	Size    int64  `json:"size"`
	Content string `json:"content"`
}

// ChatHandler handles chat requests
// chatRequest is the JSON body of POST /api/chat.
type chatRequest struct {
	Question             string                `json:"question"`
	TypedText            string                `json:"typed_text,omitempty"` // before note/file expansion; absent on programmatic dispatch
	AgentName            string                `json:"agent_name,omitempty"` // Allow specifying target agent
	Files                []UploadedFile        `json:"files,omitempty"`
	RouteContext         *chatRouteContext     `json:"route_context,omitempty"`
	WorkflowResponse     *WorkflowUserResponse `json:"workflow_response,omitempty"`
	MultiAgentMode       string                `json:"multi_agent_mode,omitempty"`
	MultiAgentThreshold  float64               `json:"multi_agent_threshold,omitempty"`
	PlanBeforeAction     bool                  `json:"plan_before_action,omitempty"`
	ApprovedActionPlanID string                `json:"approved_action_plan_id,omitempty"`
}

func (h *Handler) SetManagerGuard(check workspacemanager.WorkGuard) { h.managerGuard = check }

// ChatHandler serves POST /api/chat. It runs the chat turn as a pipeline of
// stages, most of which can short-circuit by writing a response: parse and
// resolve the question -> resolve the execution agent -> pre-routing rewrites
// (slash commands, skills, direct tools) -> workspace routing and agent load
// -> planning/approval intercepts -> planner orchestration -> tool aggregation
// -> provider dispatch.
func (h *Handler) ChatHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	if !isTrustedChatRequestSource(r) {
		orihttp.Forbidden(w, "Request origin not allowed")
		return
	}

	var req chatRequest
	if !parseChatRequest(w, r, &req) {
		return
	}
	// Every path below stores its reply through storeMessageInSession, which
	// records the stored reply on this turn (chat_turn.go).
	turnCtx, turn := withChatTurn(r.Context())
	if req.WorkflowResponse == nil && req.ApprovedActionPlanID == "" {
		turn.pastedLinks = pastedRepositoryLinks(req.TypedText)
	}
	r = r.WithContext(turnCtx)
	q := strings.TrimSpace(req.Question)
	if req.WorkflowResponse != nil {
		workflowPrompt, err := buildPromptFromWorkflowResponse(req.WorkflowResponse)
		if err != nil {
			orihttp.BadRequest(w, err.Error())
			return
		}
		q = workflowPrompt
	}
	if q == "" {
		orihttp.BadRequest(w, "empty question")
		return
	}
	originalQuery := q
	approvedActionPlanID := strings.TrimSpace(req.ApprovedActionPlanID)
	normalizedRouteContext := normalizeChatRouteContext(req.RouteContext)
	if err := h.managerGuard.Check(normalizedRouteContext.WorkspaceID); err != nil {
		orihttp.Conflict(w, err.Error())
		return
	}
	sessionID := h.getSessionID(r)
	// A shared agent's name cannot move a saved conversation to another
	// workspace. Check before reading messages or dispatching slash commands.
	const wrongConversation = "Open this conversation in its original workspace."
	guardWorkspace := normalizedRouteContext.WorkspaceID
	unfiled := false
	if sessionID != "" && h.sessionStore != nil {
		sess, err := h.sessionStore.GetSession(r.Context(), sessionID)
		if err != nil || sess == nil {
			orihttp.Conflict(w, "Conversation unavailable. Reload before sending another message.")
			return
		}
		unfiled = sess.FolderID == ""
		if unfiled && guardWorkspace != "" && h.workspaceStore != nil {
			ws, err := h.workspaceStore.Get(guardWorkspace)
			if err != nil || ws == nil || ws.SharedConversationScope() {
				orihttp.Conflict(w, wrongConversation)
				return
			}
		}
		if sess.FolderID != "" && sess.FolderID != guardWorkspace {
			if guardWorkspace != "" {
				orihttp.Conflict(w, wrongConversation)
				return
			}
			// An omitted route is not a workspace tool grant. The saved
			// workspace still imposes its setup and catalog restrictions.
			guardWorkspace = sess.FolderID
			if err := h.managerGuard.Check(guardWorkspace); err != nil {
				orihttp.Conflict(w, err.Error())
				return
			}
		}
	}
	executionAgent := h.resolveExecutionAgentName(r.Context(), sessionID, req.AgentName, normalizedRouteContext.WorkspaceID)
	if workspace.CatalogOnlyRuntime(h.workspaceStore, guardWorkspace, executionAgent.Name, h.store) {
		orihttp.Conflict(w, workspace.ErrCatalogOnlyRuntime.Error())
		return
	}
	// Nothing above keeps or passes on anything of the message, and everything
	// below may: a message whose pictures cannot be sent stops here.
	if !h.admitPictures(w, r, &req, executionAgent.Name, normalizedRouteContext) {
		return
	}
	h.dismissWaitingWrites(r.Context(), sessionID)
	if h.maybeHandleBackupAdvisor(w, r, executionAgent.Name, normalizedRouteContext.WorkspaceID, q, len(req.Files) > 0) {
		return
	}

	// Signal that the user sent a chat message. Consumed by the onboarding
	// progression detector (Tier 1 "first contact"). Fire-and-forget: Publish
	// delivers to subscribers on their own goroutines, so this never blocks the
	// chat path, and the bus may be absent in stripped-down configurations.
	h.publishMessageSent(normalizedRouteContext.WorkspaceID, req.AgentName, q)

	logger.Info("Chat request received", logger.Fields{
		"question":   q[:min(50, len(q))],
		"file_count": len(req.Files),
		"session_id": sessionID,
	})
	if executionAgent.usesCompatibilityFallback() {
		logger.Info("Chat request used compatibility execution-agent fallback", logger.Fields{
			"agent_name": executionAgent.Name,
			"source":     executionAgent.Source,
			"session_id": sessionID,
		})
	}
	for i, f := range req.Files {
		logger.Info("Received file", logger.Fields{
			"index": i,
			"name":  f.Name,
			"type":  f.Type,
			"size":  f.Size,
		})
	}
	if !executionAgent.isResolved() {
		responseText := "❌ **Error**: Chat outside a workspace goes to your Personal Assistant, and none is set up yet. Set one up from Home, or open a workspace and ask its manager."
		reason := "no personal assistant configured"
		if strings.TrimSpace(normalizedRouteContext.WorkspaceID) != "" {
			responseText = "❌ **Error**: This workspace has no runnable entry agent. Add or repair the workspace's entry agent, then try again."
			reason = "workspace has no runnable entry agent"
		}
		writeJSONResponse(w, attachRouteMetadata(map[string]any{
			"response": responseText,
		}, chatRouteMetadata{
			Mode:   routeModeAssistantChat,
			Reason: reason,
		}))
		return
	}
	if normalizedRouteContext.Origin == replyOfferPanelOrigin && normalizedRouteContext.TaskID == "" && sessionID != "" && h.sessionStore != nil && h.workspaceStore != nil && req.WorkflowResponse == nil && approvedActionPlanID == "" && len(req.Files) == 0 && q == strings.TrimSpace(req.TypedText) {
		if offer := delegation.Recognize(q); offer != nil {
			ws, err := h.workspaceStore.Get(normalizedRouteContext.WorkspaceID)
			sess, sessionErr := h.sessionStore.GetSession(r.Context(), sessionID)
			if err != nil || sessionErr != nil || ws == nil || sess == nil || ws.ID != sess.FolderID || ws.EntryAgentName() != executionAgent.Name || sess.AgentName != executionAgent.Name || req.AgentName != executionAgent.Name || !workspace.ExactLocalOrigin(r) {
				orihttp.Conflict(w, "Reopen the workspace conversation to review this request.")
				return
			}
			h.storeMessageInSession(r.Context(), sessionID, "user", q)
			h.storeMessageInSession(r.Context(), sessionID, "assistant", offer.Answer())
			writeJSONResponse(w, attachReplyRecord(r.Context(), map[string]any{"response": offer.Answer(), "delegation": offer}))
			return
		}
	}
	if h.maybeHandleAssistantSpecialistHandoff(w, r, originalQuery, sessionID, normalizedRouteContext, executionAgent, hasPictureFiles(req.Files)) {
		return
	}

	// Natural language app launch shortcut:
	// "open safari" -> "/openapp safari"
	if len(req.Files) == 0 {
		if rewritten, ok := inferOpenAppCommandFromChat(q); ok {
			logger.Debug("Auto-routed chat prompt to /openapp", logger.Fields{
				"original":  q,
				"rewritten": rewritten,
			})
			q = rewritten
		}
	}

	// Separate image files from text files for proper API handling.
	imageFiles, textFiles := partitionUploadedFiles(req.Files)

	// For text files, prepend their content to the question.
	q = buildQuestionWithUploadedFiles(q, textFiles)

	// Handle slash commands that route directly to the command handler.
	if h.dispatchSlashCommand(w, r, q, executionAgent) {
		return
	}

	// Resolve an explicit ("/skill ...") or implicit skill invocation.
	invokedSkill, done := h.resolveInvokedSkill(w, q, executionAgent)
	if done {
		return
	}
	if strings.HasPrefix(q, "/tool ") {
		h.handleDirectToolCommand(w, r, req, q, executionAgent, normalizedRouteContext, approvedActionPlanID)
		return
	}
	logger.Debug("Chat question received", logger.Fields{"question": q})
	// Context with timeout per request (prevents indefinite hang)
	base := r.Context()
	ctx, cancel := context.WithTimeout(base, ContextTimeout)
	defer cancel()

	// Load the execution agent for this chat turn.
	current := executionAgent.Name
	routeDecision := classifyUtilityRoute(originalQuery)
	// An install request with a URL is not a request to browse the URL.
	// Leave the proposal to the workspace tool and its provenance gate.
	if normalizedRouteContext.WorkspaceID != "" && containsWholeWord(strings.ToLower(originalQuery), "install") && (routeDecision.ToolName == "web_fetch" || routeDecision.ToolName == "browser") {
		routeDecision = UtilityRouteDecision{}
	}
	// A message with a picture is for the model that can see it. The shortcuts
	// that answer from the words alone (a utility tool, the planning form, the
	// planner's other agents, saving a note, a missing capability) would drop the picture.
	withPictures := len(imageFiles) > 0
	if withPictures {
		routeDecision = UtilityRouteDecision{}
	}

	if invokedSkill == nil && routeNeedsWorkspace(routeDecision.Mode) {
		hadWorkspaceContext := strings.TrimSpace(normalizedRouteContext.WorkspaceID) != ""
		routeWorkspace, wsErr := h.workspaceForRoute(current, routeDecision, normalizedRouteContext)
		if wsErr != nil {
			logger.Warn("Failed to resolve workspace for routed chat request", logger.Fields{
				"agent":        current,
				"route_mode":   routeDecision.Mode,
				"workspace_id": normalizedRouteContext.WorkspaceID,
				"error":        wsErr,
			})
		} else if routeWorkspace != nil {
			if (guardWorkspace != "" && guardWorkspace != routeWorkspace.ID) || (unfiled && routeWorkspace.SharedConversationScope()) {
				orihttp.Conflict(w, wrongConversation)
				return
			}
			if !hadWorkspaceContext {
				if err := h.managerGuard.Check(routeWorkspace.ID); err != nil {
					orihttp.Conflict(w, err.Error())
					return
				}
			}
			normalizedRouteContext = applyWorkspaceRouteContext(normalizedRouteContext, routeWorkspace)
			if !hadWorkspaceContext {
				q = enrichPromptWithWorkspaceContext(q, routeWorkspace, routeDecision.Mode)
			}
		}
	}

	ag, err := h.resolveEffectiveAgent(current, normalizedRouteContext)
	if err != nil {
		if errors.Is(err, workspace.ErrCatalogOnlyRuntime) {
			orihttp.Conflict(w, workspace.ErrCatalogOnlyRuntime.Error())
			return
		}
		if errors.Is(err, errAgentPaused) {
			orihttp.Conflict(w, fmt.Sprintf("Agent %q is disabled. Turn Enabled on before sending messages.", current))
			return
		}
		orihttp.InternalError(w, fmt.Sprintf("agent '%s' not found", current))
		return
	}

	// Some inline workspace surfaces do not have a conversation yet. A tool
	// decision must belong to one; never use an empty, shared conversation ID.
	if sessionID == "" && (len(ag.MCPServers) > 0 || ag.WorkspaceTools != nil && ag.WorkspaceTools.ownerHomeChat) && ag.route.WorkspaceID != "" && h.sessionStore != nil {
		sess := &session.Session{AgentName: current, FolderID: ag.route.WorkspaceID, Title: "Workspace chat"}
		if err := h.sessionStore.CreateSession(base, sess); err != nil {
			orihttp.InternalError(w, "Could not create the workspace conversation")
			return
		}
		sessionID = sess.ID
		r.Header.Set("X-Session-ID", sessionID)
	}
	// Only a typed drawer turn with a resolved workspace seat. Never install
	// the proposal on the shared tool factory, slash commands or task runs.
	if h.ChatScans != nil && req.WorkflowResponse == nil && approvedActionPlanID == "" && invokedSkill == nil && len(req.Files) == 0 &&
		q == strings.TrimSpace(req.TypedText) && req.AgentName == current && !executionAgent.usesCompatibilityFallback() &&
		req.RouteContext != nil && req.RouteContext.WorkspaceID == ag.route.WorkspaceID && ag.route.Origin == replyOfferPanelOrigin &&
		ag.WorkspaceTools != nil && ag.WorkspaceTools.ownerHomeChat {
		scans, owner := h.ChatScans(r)
		turn.scan = scans.ScanTool(ctx, owner, awayreview.Requester{Workspace: ag.route.WorkspaceID, Agent: current,
			Instance: ag.WorkspaceTools.executingInstanceID, Conversation: sessionID}, q)
		if scans != nil && awayreview.DirectScan(q) {
			answer := turn.scan.LocalReply(ctx)
			h.storeMessageInSession(base, sessionID, "user", q)
			h.storeMessageInSession(base, sessionID, "assistant", answer)
			writeJSONResponse(w, attachReplyRecord(base, map[string]any{"response": answer}))
			return
		}
	}
	// Rehydrate conversation history from session store so the LLM has
	// full context across page reloads and server restarts.
	h.rehydrateSessionHistory(r.Context(), sessionID, ag)

	if !withPictures && h.maybeHandleWorkspacePlanningForm(w, base, ag, current, originalQuery, sessionID, normalizedRouteContext) {
		return
	}

	if req.PlanBeforeAction && approvedActionPlanID == "" {
		classification, planDecision := h.classifyChatRequest(
			ctx, q, routeDecision, req.MultiAgentMode, req.MultiAgentThreshold)

		// Multi-step work never gets an inline approval, and chat no longer
		// starts a structured Plan for it either. The reply is terminal: it says
		// nothing was started and names the manual next step (Give work). It
		// MUST stay a `return`. Falling through would reach the utility-direct
		// path and the planner orchestration below, which execute work
		// immediately (FR-19, FR-149).
		if classification.Route == RoutePlan {
			payload := map[string]any{
				"response":           manualNextStepMessage(classification),
				"requires_approval":  false,
				"manual_next_step":   manualNextStepGiveWork,
				"work_triggers":      classification.Triggers,
				"plan_before_action": true,
			}
			writeJSONResponse(w, attachPlannerDecision(attachRouteMetadata(payload, chatRouteMetadata{
				Mode:   string(routeDecision.Mode),
				Reason: "this request is several steps and nothing was started",
			}), planDecision))
			return
		}

		if classification.Route == RouteActionPreview {
			preview, err := utilityToolPreview(q, routeDecision)
			if err != nil {
				orihttp.InternalError(w, err.Error())
				return
			}
			writeJSONResponse(w, attachPlannerDecision(attachRouteMetadata(map[string]any{
				"response":          formatActionPreviewMessage(preview),
				"requires_approval": true,
				// approval_type stays "action_plan" for now so existing clients
				// keep working; the payload beside it is the renamed shape.
				"approval_type":      "action_plan",
				"action_plan_id":     preview.ID,
				"action_preview_id":  preview.ID,
				"action_preview":     preview,
				"plan_before_action": true,
			}, chatRouteMetadata{
				Mode:   preview.RouteMode,
				Reason: "awaiting action approval",
			}), planDecision))
			return
		}
		// RouteDirect falls through: an ordinary reply needs no preview at all.
	}

	// Utility-direct requests bypass planner/delegation and execute native tools immediately.
	if invokedSkill == nil {
		if routeDecision.Mode != "" && routeDecision.Mode != UtilityRouteDirect && h.utilityTelemetry != nil {
			h.utilityTelemetry.RecordRouteDecision(string(routeDecision.Mode), routeDecision.Reason)
		}
		if h.tryHandleUtilityDirect(w, base, ag, current, originalQuery, sessionID, &routeDecision, nil) {
			return
		}
		if h.utilityTelemetry != nil {
			if routeDecision.Mode != "" {
				h.utilityTelemetry.RecordDelegationEvent(string(routeDecision.Mode), routeDecision.Reason, current)
			} else {
				h.utilityTelemetry.RecordDelegationEvent(routeModeAssistantChat, "standard assistant chat flow", current)
			}
		}
	}

	if h.maybeRejectSkillMissingMCP(w, ag, invokedSkill, normalizedRouteContext) {
		return
	}

	sessionQuery := originalQuery
	if invokedSkill != nil {
		q = buildSkillPrompt(invokedSkill.Skill, invokedSkill.Args)
		if q == "" {
			orihttp.WriteJSON(w, map[string]any{
				"response": fmt.Sprintf("❌ Skill '%s' has no prompt content.", invokedSkill.Skill.Name),
			})
			return
		}
	}

	logger.Debug("Agent MCP servers loaded", logger.Fields{"agent": current, "server_count": len(ag.MCPServers), "servers": ag.MCPServers})
	normalizedRouteContext.AgentName = current
	documents := h.documentsChatSection(ctx, normalizedRouteContext)
	adviceOnly := documents != "" && invokedSkill == nil && len(req.Files) == 0 && documentsAdviceQuestion(originalQuery)
	teaching := h.guideTeachingFor(ctx, r, req.RouteContext, normalizedRouteContext, executionAgent, ag, sessionID)
	var plannerDecision *types.PlannerDecision
	var tools []llm.Tool
	if !adviceOnly {
		if !withPictures {
			var handled bool
			plannerDecision, handled = h.maybeRunPlannerOrchestration(ctx, w, q, current, req.MultiAgentMode, req.MultiAgentThreshold)
			if handled {
				return
			}
		}
		// Only a foreground owner conversation gets the optional read, never
		// the shared workspace-tool factory, planner, task runner or direct tool.
		h.attachRecentChatView(r, req.RouteContext, normalizedRouteContext, executionAgent, ag)
		// Likewise the offer button: only the owner's own drawer turn with
		// the workspace's entry agent (reply_offer_tool.go, FR34).
		h.attachReplyOffer(r, req.RouteContext, normalizedRouteContext, executionAgent, ag)
		h.attachGuideUpdate(r, req.RouteContext, normalizedRouteContext, executionAgent, ag, sessionID, teaching)
		if turn.scan != nil {
			ag.WorkspaceTools.scan = turn.scan
		}
		ag.turnSkill = invokedSkill
		tools = h.buildChatToolList(ag, current, invokedSkill)
	}

	if !adviceOnly && !withPictures && invokedSkill == nil {
		if h.maybeHandleCapabilityRecovery(w, base, ag, current, originalQuery, sessionID, tools, plannerDecision) {
			return
		}
	}

	// Store user message in session if session ID is provided
	h.storeMessageInSession(r.Context(), sessionID, "user", sessionQuery)

	if !withPictures && h.maybeHandleWorkspaceSaveNoteWithoutModel(w, ag, current, originalQuery, base, sessionID, plannerDecision) {
		return
	}

	// Convert uploaded files to FileAttachments for tool execution
	fileAttachments := ConvertUploadedFilesToAttachments(req.Files)
	logger.Info("Converted files for tool execution", logger.Fields{
		"original_count":  len(req.Files),
		"converted_count": len(fileAttachments),
	})

	// Convert image files to llm.ImageAttachment for vision-capable providers
	var llmImages []llm.ImageAttachment
	for _, img := range imageFiles {
		llmImages = append(llmImages, llm.ImageAttachment{
			MimeType:   img.Type,
			Base64Data: img.Content,
		})
	}

	providerName, providerErr := resolveChatProviderName(current, ag, h.llmFactory)
	if providerErr != nil {
		writeJSONResponse(w, attachRouteMetadata(map[string]any{
			"response": fmt.Sprintf("❌ **Error**: %v", providerErr),
		}, chatRouteMetadata{
			Mode:   routeModeAssistantChat,
			Reason: "agent provider misconfigured",
		}))
		return
	}
	// OpenAI uses its own client. All other routes use the registered
	// provider, which can differ from the requested model or the default.
	var recipient string
	if providerName == "openai" {
		recipient = "openai"
	} else if h.llmFactory != nil {
		if provider, err := h.llmFactory.GetProvider(providerName); err == nil && provider != nil {
			recipient = provider.Name()
		}
	}
	ctx, ag.memoryRecipient = workspace.WithMemoryRecipient(ctx, recipient, current, h.reviewedMemory)

	// Resolve any closed-vocabulary variables in the agent's base prompt. When it
	// used variables, the author placed context explicitly, so the generic
	// workspace-context layer is suppressed (PRD FR24).
	basePromptHasVars := h.resolveAgentBasePromptVars(ctx, normalizedRouteContext, ag)
	toolRuntimeSystemPrompt := ""
	if !basePromptHasVars && !adviceOnly {
		toolRuntimeSystemPrompt = h.buildRuntimeSystemPrompt(ctx, normalizedRouteContext)
	}
	// Assessment discussion is a lead-agent capability, not a generic
	// snapshot. Authored prompt variables must not suppress its guidance.
	if assessmentPrompt := workspaceAssessmentPrompt(ag); assessmentPrompt != "" {
		toolRuntimeSystemPrompt = strings.TrimSpace(toolRuntimeSystemPrompt + "\n\n" + assessmentPrompt)
	}
	// A song's facts for the Home's app assistant working in that song, like the
	// assessment guidance above: authored prompt variables must not suppress them,
	// and they are rebuilt every turn, never stored in the conversation.
	if songFacts := h.songFactsPromptSection(ctx, normalizedRouteContext.WorkspaceID, current); songFacts != "" {
		toolRuntimeSystemPrompt = strings.TrimSpace(toolRuntimeSystemPrompt + "\n\n" + songFacts)
	}
	// The conversation's note, in the owner's drawer turn with the entry agent
	// (conversation-note FR38), so a change goes to it by id.
	if conversationNote := h.conversationNotePrompt(ctx, ag, sessionID); conversationNote != "" {
		toolRuntimeSystemPrompt = strings.TrimSpace(toolRuntimeSystemPrompt + "\n\n" + conversationNote)
	}
	if adviceOnly {
		// Generic workspace context advertises tools for looking things up. A
		// placement question is advice from saved evidence, never a request to look.
		toolRuntimeSystemPrompt = "Answer in plain conversation from the saved context below. No tools are available. Do not simulate a lookup or claim to have checked files, notes, or chats."
	} else if guidance := h.recentProjectsOwnerGuidance(r, ag); guidance != "" {
		toolRuntimeSystemPrompt += "\n" + guidance
	}
	if documents != "" {
		toolRuntimeSystemPrompt = strings.TrimSpace(toolRuntimeSystemPrompt + "\n\n" + documents)
	}
	// The workspace's rules and the goal's Boundaries reach every chat turn:
	// authored prompt variables and the advice-only prompt above do not
	// suppress them (workspace-rules FR1, FR12).
	if standing := h.workspaceStandingPrompt(normalizedRouteContext); standing != "" {
		toolRuntimeSystemPrompt = strings.TrimSpace(toolRuntimeSystemPrompt + "\n\n" + standing)
	}
	// A Base role the agent holds on top of its own instructions (the
	// workspace's manager leading the Base it became) reaches every turn here,
	// as a hired holder's own instructions do: nothing above suppresses it.
	if role := h.equippedRolePrompt(normalizedRouteContext); role != "" {
		toolRuntimeSystemPrompt = strings.TrimSpace(toolRuntimeSystemPrompt + "\n\n" + role)
	}
	// Only the owner's own conversation with the bound Base manager gets
	// confirmed preferences (general Bases) or a tagging hint (Music).
	if guidance := h.baseManagerPrompt(ctx, r, req.RouteContext, normalizedRouteContext, executionAgent, ag,
		sessionID, originalQuery); guidance != "" {
		toolRuntimeSystemPrompt = strings.TrimSpace(toolRuntimeSystemPrompt + "\n\n" + guidance)
	}
	if guidance := h.guideTeachingPrompt(ctx, teaching, ag, sessionID); guidance != "" {
		toolRuntimeSystemPrompt = strings.TrimSpace(toolRuntimeSystemPrompt + "\n\n" + guidance)
	}
	h.setPictureLook(ag, current, providerName)

	// The CLI providers (Codex, Claude Code) broker Ori's tools through the
	// shared tool loop.
	if isCLIChatProvider(providerName) && h.llmFactory != nil {
		h.handleCLIChat(w, r, providerName, ag, q, tools, current, base, fileAttachments, llmImages, plannerDecision, toolRuntimeSystemPrompt, normalizedRouteContext)
		return
	}

	// Route Anthropic-backed models through the Claude provider.
	if providerName == "claude" && h.llmFactory != nil {
		// Use Claude provider
		h.handleClaudeChat(w, r, ag, q, tools, current, base, fileAttachments, llmImages, plannerDecision, toolRuntimeSystemPrompt)
		return
	}

	if llm.IsLocalProviderName(providerName) {
		h.handleLocalProviderChat(w, r, ag, q, tools, current, base, fileAttachments, llmImages, plannerDecision, toolRuntimeSystemPrompt, providerName)
		return
	}

	if providerName == "gemini" {
		h.handleGeminiChat(w, r, ag, q, tools, current, base, fileAttachments, llmImages, plannerDecision, toolRuntimeSystemPrompt)
		return
	}

	if providerName != "openai" {
		writeJSONResponse(w, attachRouteMetadata(map[string]any{
			"response": fmt.Sprintf("❌ **Error**: Agent %q is configured with unsupported provider %q.", current, providerName),
		}, chatRouteMetadata{
			Mode:   routeModeAssistantChat,
			Reason: "unsupported provider",
		}))
		return
	}

	// OpenAI models require an API key; return a clear error if none is configured.
	if h.clientFactory != nil && !h.clientFactory.HasKeyForAgent(ag.Agent) {
		writeJSONResponse(w, map[string]any{
			"response": "❌ **Error**: OpenAI API key is not configured. Set `OPENAI_API_KEY` for the server process, or add an API key in the app Settings.",
		})
		return
	}

	// Handle OpenAI models
	agentClient := h.getClientForAgent(ag.Agent)
	h.handleOpenAIChat(w, r, ag, q, tools, current, base, fileAttachments, llmImages, agentClient, plannerDecision, toolRuntimeSystemPrompt)
}

// handleDirectToolCommand executes a "/tool <name> {json}" chat message
// directly, bypassing LLM decision-making. It always writes the response.
func (h *Handler) handleDirectToolCommand(w http.ResponseWriter, r *http.Request, req chatRequest, q string, executionAgent executionAgentResolution, normalizedRouteContext normalizedChatRouteContext, approvedActionPlanID string) {
	// Direct tool execution - bypass LLM decision-making
	cmd, err := parseDirectToolCommand(q)
	if err != nil {
		// Return parsing error as response
		orihttp.WriteJSON(w, attachRouteMetadata(map[string]any{
			"response":         fmt.Sprintf("❌ **Invalid command**: %v\n\nFormat: `/tool <tool_name> {\"key\": \"value\"}`\nExample: `/tool math {\"operation\": \"add\", \"a\": 5, \"b\": 3}`", err),
			"direct_tool_call": true,
			"success":          false,
		}, chatRouteMetadata{
			Mode: routeModeDirectTool,
		}))
		return
	}

	// Attach files to the command if present
	if len(req.Files) > 0 {
		cmd.Files = ConvertUploadedFilesToAttachments(req.Files)
	}

	// Load agent - use session-bound agent if available
	current := executionAgent.Name
	if current == "" {
		orihttp.InternalError(w, "no agent available for direct tool execution")
		return
	}
	ag, err := h.resolveEffectiveAgent(current, normalizedRouteContext)
	if err != nil {
		if errors.Is(err, workspace.ErrCatalogOnlyRuntime) {
			orihttp.Conflict(w, workspace.ErrCatalogOnlyRuntime.Error())
			return
		}
		if errors.Is(err, errAgentPaused) {
			orihttp.Conflict(w, fmt.Sprintf("Agent %q is disabled. Turn Enabled on before starting a chat or running tools.", current))
			return
		}
		orihttp.InternalError(w, fmt.Sprintf("agent '%s' not found", current))
		return
	}

	if cmd.ToolName == "workspace_manage_mcp" {
		tool, _ := h.findTool(ag, cmd.ToolName)
		if _, needsCard := setupAction(tool, cmd.Args); needsCard {
			sid := h.getSessionID(r)
			if sid == "" && ag.WorkspaceTools != nil && ag.WorkspaceTools.ownerHomeChat {
				sess := &session.Session{AgentName: current, FolderID: ag.route.WorkspaceID, Title: "Workspace chat"}
				if err := h.sessionStore.CreateSession(r.Context(), sess); err != nil {
					writeErrorResponse(w, "Could not create the workspace conversation")
					return
				}
				sid = sess.ID
			}
			h.storeMessageInSession(r.Context(), sid, "user", req.Question)
			proposal, _, err := h.inspectChatCall(r.Context(), ag, tool, cmd.Args, sid, true)
			if err != nil {
				writeErrorResponse(w, err.Error())
				return
			}
			proposal.requested = cmd.ToolName
			batch := ExecuteToolCallsResult{waiting: &waitingWrites{calls: []writeProposal{*proposal}}, Results: []ToolCallResult{{Function: cmd.ToolName}}}
			h.showWriteCard(w, r.Context(), ag.route, current, sid, batch, func(w http.ResponseWriter, ctx context.Context, done ExecuteToolCallsResult) {
				reply := done.Results[0]
				h.storeMessageInSession(ctx, sid, "assistant", reply.Result)
				writeJSONResponse(w, map[string]any{"response": reply.Result, "success": reply.Success})
			})
			return
		}
	}
	if req.PlanBeforeAction && approvedActionPlanID == "" {
		if _, found := h.findTool(ag, cmd.ToolName); !found {
			if reason := h.switchedOffReason(ag, cmd.ToolName); reason != "" {
				writeJSONResponse(w, formatDirectToolResponse(&DirectToolResult{ToolName: cmd.ToolName, ToolArgs: cmd.Args, Result: reason, Error: reason}))
				return
			}
		}
		// A `/tool` command is the canonical immediate action: the user named
		// exactly one tool, so there is nothing to plan.
		preview, err := directToolPreview(q, cmd)
		if err != nil {
			orihttp.InternalError(w, err.Error())
			return
		}
		response := attachRouteMetadata(map[string]any{
			"response":           formatActionPreviewMessage(preview),
			"requires_approval":  true,
			"approval_type":      "action_plan",
			"action_plan_id":     preview.ID,
			"action_preview_id":  preview.ID,
			"action_preview":     preview,
			"plan_before_action": true,
		}, chatRouteMetadata{
			Mode:   routeModeDirectTool,
			Reason: "awaiting action approval",
		})
		writeJSONResponse(w, response)
		return
	}

	if providerName, err := resolveChatProviderName(current, ag, h.llmFactory); err == nil {
		h.setPictureLook(ag, current, providerName)
	}
	result := h.executeDirectTool(r.Context(), ag, cmd)

	// Add to conversation history for context
	ag.Messages = append(ag.Messages, openai.UserMessage(q))
	ag.Messages = append(ag.Messages, openai.AssistantMessage(result.Result))
	_ = h.persistAgent(current, ag)

	// Return formatted response
	response := formatDirectToolResponse(result)
	writeJSONResponse(w, response)
	return
}

// maybeHandleWorkspacePlanningForm intercepts prompts that require a
// workspace planning form before any model call, returning true when it has
// written the form response.
func (h *Handler) maybeHandleWorkspacePlanningForm(w http.ResponseWriter, base context.Context, ag *resolvedChatAgent, current, originalQuery, sessionID string, normalizedRouteContext normalizedChatRouteContext) bool {
	if planningResp := maybeBuildWorkspacePlanningFormResponse(ag, originalQuery, normalizedRouteContext, h.workspaceStore, h.sessionStore); planningResp != nil && planningResp.Form != nil {
		responseText := strings.TrimSpace(planningResp.ResponseText)
		if responseText == "" {
			responseText = "Complete the planning step below."
		}

		ag.Messages = append(ag.Messages, openai.UserMessage(originalQuery))
		ag.Messages = append(ag.Messages, openai.AssistantMessage(responseText))
		_ = h.persistAgent(current, ag)

		h.storeMessageInSession(base, sessionID, "user", originalQuery)
		h.storeMessageInSession(base, sessionID, "assistant", responseText)

		writeJSONResponse(w, attachRouteMetadata(map[string]any{
			"response":      responseText,
			"planning_form": planningResp.Form,
			"workflow_step": buildWorkflowStepFromPlanningForm(planningResp.Form, sessionID),
		}, chatRouteMetadata{
			Mode:   routeModeAssistantChat,
			Reason: "workspace planning form required",
		}))
		return true
	}
	return false
}

// maybeRejectSkillMissingMCP rejects an invoked skill whose required MCP
// connectors are not enabled on the agent, returning true when it has written
// the dependency-resolution response.
func (h *Handler) maybeRejectSkillMissingMCP(w http.ResponseWriter, ag *resolvedChatAgent, invokedSkill *skillInvocation, normalizedRouteContext normalizedChatRouteContext) bool {
	if invokedSkill != nil && len(invokedSkill.Skill.RequiredMCPServers) > 0 {
		missing := missingMCPServers(ag.MCPServers, invokedSkill.Skill.RequiredMCPServers)
		if len(missing) > 0 {
			primaryServer := missing[0]
			preferenceKey := ""
			workspaceID := strings.TrimSpace(normalizedRouteContext.WorkspaceID)
			if workspaceID != "" {
				preferenceKey = workspace.DependencyPreferenceKey(dependencyTypeWorkspaceMCP, primaryServer)
			}
			writeJSONResponse(w, attachDependencyResolution(map[string]any{
				"response": fmt.Sprintf("❌ Skill '%s' requires MCP connectors: %s. Bind them from the target workspace.", invokedSkill.Skill.Name, strings.Join(missing, ", ")),
			}, &dependencyResolution{
				Version:            1,
				Title:              "Required MCP connectors are not enabled",
				Summary:            fmt.Sprintf("Enable the required connector for skill \"%s\" before retrying.", invokedSkill.Skill.Name),
				ReasonCode:         "skill_required_mcp_missing",
				RecommendedSurface: dependencyResolutionSurfaceModal,
				RetryContext:       buildDefaultRetryContext(workspaceID != ""),
				Steps: []dependencyResolutionStep{
					{
						ID:           "skill-required-mcp",
						Type:         dependencyTypeWorkspaceMCP,
						DisplayName:  primaryServer,
						Summary:      fmt.Sprintf("Enable %s in the current workspace to run \"%s\".", primaryServer, invokedSkill.Skill.Name),
						RiskLevel:    "low",
						Suppressible: workspaceID != "",
						Actions:      buildSkillRequiredMCPActions(workspaceID, primaryServer, preferenceKey),
					},
				},
			}))
			return true
		}
	}
	return false
}

// maybeRunPlannerOrchestration runs planner-first multi-agent routing. When
// the planner selects (and successfully executes) a multi-agent plan it
// writes the orchestration response and returns handled=true; otherwise it
// returns the planner decision (which may be nil) for the single-agent path.
func (h *Handler) maybeRunPlannerOrchestration(ctx context.Context, w http.ResponseWriter, q, current, requestedMode string, requestedThreshold float64) (*types.PlannerDecision, bool) {
	var plannerDecision *types.PlannerDecision
	if h.orchestrator == nil {
		return nil, false
	}

	mode, threshold := h.orchestrator.GetMultiAgentDefaults()
	if requestedMode != "" {
		if parsed, ok := types.ParseMultiAgentMode(strings.ToLower(strings.TrimSpace(requestedMode))); ok {
			mode = parsed
		}
	}
	if requestedThreshold > 0 {
		threshold = requestedThreshold
	}

	if mode != types.MultiAgentModeOff {
		plan, err := h.orchestrator.PlanTask(ctx, q)
		if err != nil {
			logger.Error("Planner failed", logger.Fields{"error": err})
		} else {
			decision := h.orchestrator.DecideMultiAgent(plan, mode, threshold)
			plannerDecision = &decision
			logger.Info("Planner routing decision", logger.Fields{
				"mode":        decision.Mode,
				"complexity":  decision.ComplexityScore,
				"threshold":   decision.Threshold,
				"multi_agent": decision.MultiAgent,
			})

			if decision.MultiAgent {
				result, err := h.orchestrator.ExecutePlannedTask(ctx, current, q, plan, decision, 10*time.Minute)
				if err != nil {
					logger.Error("Orchestration failed", logger.Fields{"error": err})
				} else if result.Status == orchestration.StatusNeedsManualWork {
					// The work needs an agent that does not exist. Nothing was
					// started, queued or proposed; the reply is terminal advice, the
					// same one a plan-required request gets, and never a receipt for
					// work that did not run.
					logger.Info("Planned work needs a new agent; nothing started", logger.Fields{})
					writeNeedsNewAgentReply(w, plannerDecision)
					return plannerDecision, true
				} else {
					logger.Info("Orchestration completed successfully", logger.Fields{})
					responseText := result.FinalOutput
					if h.utilityTelemetry != nil {
						h.utilityTelemetry.RecordDelegationEvent(routeModeSpecialistFlow, "planner selected multi-agent execution", current)
					}
					receipt := buildActionReceipt(
						"orchestration",
						"Executed multi-agent workflow",
						"planner selected multi-agent execution",
						"",
						"",
						responseText,
						0,
						result.Error == "",
						result.Error,
					)
					orihttp.WriteJSON(w, attachActionReceipts(attachRouteMetadata(map[string]any{
						"response":         responseText,
						"orchestrated":     true,
						"workspace_id":     result.WorkspaceID,
						"status":           result.Status,
						"planner_decision": result.PlannerDecision,
						"planner_plan":     plan,
					}, chatRouteMetadata{
						Mode:   routeModeSpecialistFlow,
						Reason: "planner selected multi-agent execution",
					}), []ActionReceipt{receipt}))
					return plannerDecision, true
				}
			}
		}
	} else {
		decision := types.PlannerDecision{
			ComplexityScore: 0,
			Threshold:       threshold,
			Mode:            string(mode),
			MultiAgent:      false,
			Rationale:       "Multi-agent disabled",
			CreatedAt:       time.Now(),
		}
		plannerDecision = &decision
	}
	return plannerDecision, false
}

// writeNeedsNewAgentReply answers planned work that needs an agent which does
// not exist: terminal advice naming Give work, with no receipt, no approval and
// nothing queued. It never reports the work as run.
func writeNeedsNewAgentReply(w http.ResponseWriter, planner *types.PlannerDecision) {
	writeJSONResponse(w, attachPlannerDecision(attachRouteMetadata(map[string]any{
		"response": manualNextStepMessage(PlanningClassification{
			Reason: "This is more than a single action because it needs an agent that doesn't exist yet.",
		}),
		"requires_approval": false,
		"manual_next_step":  manualNextStepGiveWork,
	}, chatRouteMetadata{
		Mode:   routeModeAssistantChat,
		Reason: "this request needs a new agent and nothing was started",
	}), planner))
}

// buildChatToolList aggregates the tool definitions offered to the model for
// this turn: native utility tools, workspace-scoped tools, and MCP tools from
// the agent's enabled servers. Duplicate names keep the first definition
// except when an MCP tool should supersede a same-named utility tool. The
// list is then filtered for an invoked skill and path-prioritized.
func (h *Handler) buildChatToolList(ag *resolvedChatAgent, current string, invokedSkill *skillInvocation) []llm.Tool {
	ag.offTools = nil
	tools := []llm.Tool{}
	toolIndex := make(map[string]int)
	toolSource := make(map[string]string)
	appendTool := func(def llm.Tool, source string) {
		name := strings.TrimSpace(def.Name)
		if name == "" {
			return
		}
		if idx, exists := toolIndex[name]; exists {
			if source == "mcp" && toolSource[name] == "utility" && shouldPreferMCPToolOverUtility(name) {
				tools[idx] = def
				toolSource[name] = source
			}
			return
		}
		toolIndex[name] = len(tools)
		toolSource[name] = source
		tools = append(tools, def)
	}

	// Add native utility tools first
	if h.utilityRegistry != nil {
		for _, def := range h.utilityRegistry.ListToolDefinitions() {
			if !isUtilityToolAllowedForAgent(ag.Agent, def.Name) {
				continue
			}
			if shouldSuppressUtilityToolForAgent(ag, def.Name) {
				continue
			}
			appendTool(llm.Tool{
				Name:        def.Name,
				Description: def.Description,
				Parameters:  def.Parameters,
			}, "utility")
		}
	}

	// Add workspace-scoped tools when in a workspace context
	if ag.WorkspaceTools != nil {
		wsTools := ag.WorkspaceTools.Tools()
		logger.Info("Adding workspace tools to LLM request", logger.Fields{
			"count": len(wsTools),
		})
		for _, wt := range wsTools {
			def := wt.Definition()
			logger.Debug("Registering workspace tool", logger.Fields{"name": def.Name})
			appendTool(llm.Tool{
				Name:        def.Name,
				Description: def.Description,
				Parameters:  def.Parameters,
			}, "workspace")
		}
	} else {
		logger.Debug("No workspace tools to add (WorkspaceTools is nil)")
	}

	// Add MCP tools for enabled servers
	logger.Debug("Checking MCP servers for agent", logger.Fields{"agent": current, "server_count": len(ag.MCPServers), "servers": ag.MCPServers})
	if h.mcpRegistry != nil && len(ag.MCPServers) > 0 {
		logger.Debug("Loading MCP tools for agent", logger.Fields{"agent": current})
		for _, serverName := range ag.MCPServers {
			logger.Debug("Attempting to get tools for MCP server", logger.Fields{"server": serverName})
			mcpTools, off, err := h.getMCPToolInventory(serverName)
			if err != nil {
				logger.Warn("Failed to get MCP tools for server", logger.Fields{"server": serverName, "error": err})
				continue
			}
			ag.offTools = append(ag.offTools, off...)
			mcpTools = filterAllowedMCPTools(mcpTools, ag.MCPToolAllowlist, serverName)
			mcpTools = applyMCPRepoScope(mcpTools, ag.MCPRepoScope, serverName)
			for _, mcpTool := range mcpTools {
				mcpDef := mcpTool.Definition()
				appendTool(llm.Tool{
					Name:        mcpDef.Name,
					Description: mcpDef.Description,
					Parameters:  mcpDef.Parameters,
				}, "mcp")
			}
			logger.Debug("Added MCP tools from server", logger.Fields{"count": len(mcpTools), "server": serverName})
		}
	}

	if invokedSkill != nil {
		tools = filterToolsForSkill(tools, invokedSkill.Skill)
	}
	tools = prioritizeToolsForPath(ag.Agent, tools)
	return tools
}

// isImageMimeType checks if a MIME type represents an image
func isImageMimeType(mimeType string) bool {
	switch mimeType {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		return true
	default:
		return false
	}
}

func isTrustedChatRequestSource(r *http.Request) bool {
	if r == nil {
		return false
	}

	origin := strings.TrimSpace(r.Header.Get("Origin"))
	referer := strings.TrimSpace(r.Header.Get("Referer"))
	if origin == "" && referer == "" {
		// Non-browser clients (CLI/tests) may omit browser source headers.
		return true
	}

	requestHost, requestPort := splitHostPortForSourceCheck(r.Host)
	if requestHost == "" {
		return false
	}

	if origin != "" && !sourceURLMatchesRequestHost(origin, requestHost, requestPort) {
		return false
	}
	if referer != "" && !sourceURLMatchesRequestHost(referer, requestHost, requestPort) {
		return false
	}
	return true
}

func sourceURLMatchesRequestHost(rawSourceURL, requestHost, requestPort string) bool {
	parsed, err := url.Parse(strings.TrimSpace(rawSourceURL))
	if err != nil {
		return false
	}

	sourceHost, sourcePort := splitHostPortForSourceCheck(parsed.Host)
	if sourceHost == "" {
		return false
	}

	sameHost := strings.EqualFold(sourceHost, requestHost)
	sameLoopback := isLoopbackHost(sourceHost) && isLoopbackHost(requestHost)
	if !sameHost && !sameLoopback {
		return false
	}

	// Only enforce strict port equality when both sides provide explicit ports.
	if sourcePort != "" && requestPort != "" && sourcePort != requestPort {
		return false
	}
	// If request host omits a port, only allow default browser ports from source.
	if sourcePort != "" && requestPort == "" && sourcePort != "80" && sourcePort != "443" {
		return false
	}
	return true
}

func splitHostPortForSourceCheck(rawHost string) (string, string) {
	host := strings.TrimSpace(rawHost)
	if host == "" {
		return "", ""
	}
	u := &url.URL{Host: host}
	return strings.ToLower(strings.TrimSpace(u.Hostname())), strings.TrimSpace(u.Port())
}

func isLoopbackHost(host string) bool {
	candidate := strings.ToLower(strings.TrimSpace(host))
	if candidate == "" {
		return false
	}
	if candidate == "localhost" {
		return true
	}
	ip := net.ParseIP(candidate)
	return ip != nil && ip.IsLoopback()
}

func isCodexProviderOrModel(provider, model string) bool {
	if strings.EqualFold(strings.TrimSpace(provider), "codex") {
		return true
	}
	return strings.Contains(strings.ToLower(strings.TrimSpace(model)), "codex")
}

func isParseableDocument(filename string) bool {
	switch strings.ToLower(filepath.Ext(filename)) {
	case ".pdf", ".docx", ".pptx", ".xlsx":
		return true
	default:
		return false
	}
}

func parseUploadedFileText(file UploadedFile) (string, error) {
	decoded, err := base64.StdEncoding.DecodeString(file.Content)
	if err != nil {
		return "", fmt.Errorf("invalid base64 content")
	}

	if err := fileparser.ValidateFileSize(int64(len(decoded))); err != nil {
		return "", err
	}

	return fileparser.ParseFile(file.Name, decoded)
}
