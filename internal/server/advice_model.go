package server

import (
	"context"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
)

// A new hire uses the reviewed default. An existing definition never borrows
// another model, a workspace configuration or the Manager's authority.
func (b *ServerBuilder) adviceModel(name, provider, model string, hire bool) (string, string, sessionhttp.ReplyNoteChat) {
	if hire {
		provider, model = b.systemModel()
	}
	if provider == "" || model == "" || b.validateModel(provider, model) != nil {
		return provider, model, nil
	}
	p, err := b.llmFactory.GetProvider(provider)
	if err != nil || p == nil || !p.Capabilities().SupportsIsolatedChat {
		return provider, model, nil
	}
	return provider, model, func(ctx context.Context, request llm.ChatRequest) (*llm.ChatResponse, error) {
		request.Isolated = true
		if err := llm.CheckIsolatedRequest(request); err != nil {
			return nil, err
		}
		response, err := p.Chat(ctx, request)
		if err == nil && response != nil && b.costTracker != nil && response.Usage.TotalTokens > 0 {
			if err := b.costTracker.TrackUsage(provider, model, name, response.Usage, ""); err != nil {
				logger.Warn("Failed to track advice usage", logger.Fields{"error": err})
			}
		}
		return response, err
	}
}
