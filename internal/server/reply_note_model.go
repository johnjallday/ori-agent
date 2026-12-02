package server

import (
	"context"
	"errors"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
)

// replyNoteModel is the model a workspace conversation's agent runs on, for
// "Turn into a note": the same model its chat turns use. Each call is recorded
// in the usage record under the agent, like a chat turn.
func (b *ServerBuilder) replyNoteModel(_ context.Context, workspaceID, agentName string) (sessionhttp.ReplyNoteChat, string, error) {
	if b.workspaceStore == nil || b.llmFactory == nil {
		return nil, "", errors.New("models are not wired")
	}
	local, found, err := b.workspaceStore.GetWorkspaceAgent(workspaceID, agentName)
	if err != nil || !found || local == nil {
		if err == nil {
			err = errors.New("the agent is not in this workspace")
		}
		return nil, "", err
	}
	chat, ref, err := b.toolModelFor(local.Settings)
	if err != nil {
		return nil, "", err
	}
	if chat == nil {
		return nil, "", folderlook.ErrNoModel
	}
	providerName := libraryManagerProviderName(local.Settings.Provider, ref.Model, b.llmFactory)
	return func(ctx context.Context, request llm.ChatRequest) (*llm.ChatResponse, error) {
		response, err := chat(ctx, request)
		if err == nil && response != nil && b.costTracker != nil && response.Usage.TotalTokens > 0 {
			if trackErr := b.costTracker.TrackUsage(providerName, ref.Model, agentName, response.Usage, ""); trackErr != nil {
				logger.Warn("Failed to track usage", logger.Fields{"error": trackErr})
			}
		}
		return response, err
	}, ref.Model, nil
}
