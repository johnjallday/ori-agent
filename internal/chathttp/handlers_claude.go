package chathttp

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/toolapi"
	"github.com/johnjallday/ori-agent/internal/types"
)

// handleClaudeChat handles chat requests for Claude models using the provider system
func (h *Handler) handleClaudeChat(w http.ResponseWriter, r *http.Request, ag *resolvedChatAgent, userMessage string, tools []llm.Tool, agentName string, baseCtx context.Context, files []toolapi.FileAttachment, images []llm.ImageAttachment, plannerDecision *types.PlannerDecision, runtimeSystemPrompt string) {
	sessionID := h.getSessionID(r)
	ctx, cancel := context.WithTimeout(baseCtx, ChatRequestTimeout)
	defer cancel()

	// Get Claude provider
	provider, err := h.llmFactory.GetProvider("claude")
	if err != nil {
		writeErrorResponse(w, fmt.Sprintf("Claude provider not available: %v", err))
		return
	}

	// Build message list
	systemPrompt := composeRuntimeSystemPrompt(
		h.buildChatSystemPrompt(
			ag, agentName,
			tools,
		),
		runtimeSystemPrompt,
	)
	if len(tools) > 0 {
		// In from the first request, not added after the first tool call: a
		// changed system prompt would discard the prompt cache and make
		// Claude's thinking so far unusable.
		systemPrompt += "\n\nOnce you have called a tool, in the reply that follows: " + getFollowUpSystemPrompt()
	}
	messages := buildLLMConversationMessages(ag.Messages, userMessage, images)
	if len(images) > 0 {
		logger.Info("Claude chat with images", logger.Fields{"image_count": len(images)})
	}

	// Call Claude
	start := time.Now()
	resp, err := ag.memoryRecipient.Chat(ctx, provider, llm.ChatRequest{
		Model:        ag.Settings.Model,
		Messages:     messages,
		SystemPrompt: systemPrompt,
		Tools:        tools,
		Temperature:  ag.Settings.Temperature,
		MaxTokens:    defaultChatMaxTokens,
	})
	if declined := declinedReply(err); declined != "" {
		h.trackUsageCommon("claude", ag.Settings.Model, agentName, llm.FailedUsage(err), ag.Agent, userMessage)
		writeErrorResponse(w, declined)
		return
	}
	if err != nil {
		writeErrorResponse(w, err.Error())
		return
	}

	// Track usage and cost
	h.trackUsageCommon("claude", ag.Settings.Model, agentName, resp.Usage, ag.Agent, userMessage)

	// Tool-call branch
	if len(resp.ToolCalls) > 0 {
		h.handleClaudeToolCalls(w, ctx, ag, agentName, messages, resp, tools, files, provider, baseCtx, start, sessionID, userMessage, plannerDecision, systemPrompt)
		return
	}

	// Plain answer path (no tool calls)
	text := getResponseText(resp.Content)

	logger.Debug("Claude chat response completed", logger.Fields{"duration": time.Since(start)})
	_ = h.persistAgent(agentName, ag)

	// Store assistant response in session
	h.storeMessageInSession(baseCtx, sessionID, "assistant", text)

	writeJSONResponse(w, attachReplyRecord(baseCtx, attachPlannerDecision(attachRouteMetadata(map[string]any{
		"response": text,
	}, chatRouteMetadata{
		Mode: routeModeAssistantChat,
	}), plannerDecision)))
}

// handleClaudeToolCalls handles tool execution for Claude via the shared
// provider tool loop. Follow-up turns send the first request's system prompt
// unchanged; handleClaudeChat has already put the follow-up guidance in it.
func (h *Handler) handleClaudeToolCalls(
	w http.ResponseWriter,
	ctx context.Context,
	ag *resolvedChatAgent,
	agentName string,
	messages []llm.Message,
	resp *llm.ChatResponse,
	tools []llm.Tool,
	files []toolapi.FileAttachment,
	provider llm.Provider,
	baseCtx context.Context,
	start time.Time,
	sessionID string,
	userMessage string,
	plannerDecision *types.PlannerDecision,
	systemPrompt string,
) {
	logger.Info("Claude requested tool calls", logger.Fields{"count": len(resp.ToolCalls)})
	_ = start
	h.runProviderToolLoop(w, ctx, baseCtx, providerToolLoopRun{
		Agent:                ag,
		AgentName:            agentName,
		Messages:             messages,
		InitialResponse:      resp,
		Tools:                tools,
		Files:                files,
		Provider:             provider,
		SessionID:            sessionID,
		UserMessage:          userMessage,
		PlannerDecision:      plannerDecision,
		ProviderLabel:        "claude",
		FollowUpSystemPrompt: systemPrompt,
		FinalSystemPrompt:    systemPrompt + "\n\n" + getFinalToolLoopSynthesisPrompt(),
	})
}
