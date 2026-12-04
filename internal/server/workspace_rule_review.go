package server

import (
	"context"
	"errors"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func (b *ServerBuilder) reviewWorkspaceRules(ctx context.Context, snapshot string) (string, error) {
	provider, model := b.systemModel()
	if provider == "" || model == "" || b.llmFactory == nil {
		return "", errors.New("no system model")
	}
	choice, err := b.llmFactory.GetSystemModelProvider(provider, model)
	if err != nil {
		return "", err
	}
	if !choice.Provider.Capabilities().SupportsIsolatedChat {
		return "", llm.ErrIsolationUnsupported
	}
	response, err := choice.Provider.Chat(ctx, llm.ChatRequest{Model: choice.Model, SystemPrompt: workspace.RuleReviewInstructions, Messages: []llm.Message{{Role: "user", Content: snapshot}}, Isolated: true, SingleAttempt: true, MaxTokens: 1500})
	if err != nil {
		return "", err
	}
	if response == nil {
		return "", errors.New("no answer")
	}
	return response.Content, nil
}

// Begin only from the canonical folder record. A failed lookup is not proof a
// project has no Home (the lean DB projection may lack that relationship).
func (b *ServerBuilder) beginDueRulesReview(id string) (*workspace.RuleReview, error) {
	if b.workspaceFileStore == nil {
		return nil, nil
	}
	ws, err := b.workspaceFileStore.Get(id)
	if err != nil {
		return nil, err
	}
	if ws.GetAssistantProjectLink() != nil {
		return nil, nil
	}
	return workspace.NewMemoryStore(b.workspaceFileStore).BeginRuleReview(ws, false, b.latestReviewLook(id), time.Now())
}

// Use the completed look's receipt, not UpdatedAt (Keep or setup changes
// that too). Linked folders have separate records in the same workspace.
func (b *ServerBuilder) latestReviewLook(id string) time.Time {
	var latest time.Time
	if b.workspaceFileStore == nil {
		return latest
	}
	store := folderagent.NewStore(b.workspaceFileStore.GetFolderPath)
	for _, link := range append(store.Links(id), "") {
		rec, err := store.ReadAt(folderagent.RecordKey{WorkspaceID: id, Link: link})
		if err != nil || rec.Turn == nil {
			continue
		}
		switch rec.State {
		case folderagent.StateReported, folderagent.StateKept, folderagent.StateSettingUp, folderagent.StateSetUp:
			if rec.Turn.FinishedAt.After(latest) {
				latest = rec.Turn.FinishedAt
			}
		}
	}
	return latest
}
