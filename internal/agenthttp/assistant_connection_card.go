package agenthttp

import (
	"context"
	"errors"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/session"
)

// hqCheckpoint exists only between model steps in this process. It contains
// neither the provider client nor a live request context. positions index the
// already appended tool messages, so a mixed batch resumes in model order
// without replaying its reads (or any of its writes).
type hqCheckpoint struct {
	reads           []session.ServerRead
	settled         bool
	ledger          *evidenceLedger
	captureID       string
	savedNote       *personalassistant.SecondBrainCaptureView
	userMessageID   string
	provider, model string
	next            int
	messages        []llm.Message
	userIndex       int
	writes          []HQWrite
	positions       []int
}

func (*hqCheckpoint) Error() string { return "waiting for a decision" }

func (h *HomeAssistantAskHandler) pauseHQTurn(ctx context.Context, req HomeAssistantAskRequest, prompt, intent string, identity *HomeAssistantIdentity, work *PersonalAssistantWorkContext, conv *openConversation, cp *hqCheckpoint) HomeAssistantAskResponse {
	reply := HomeAssistantAskResponse{Intent: intent, Identity: identity, Response: "Could not save the request. The proposed writes did not run."}
	cards, ok := h.HQConnections.(HQCardBroker)
	if !ok || conv == nil {
		return reply
	}
	state := unstoredConversation(conv)
	if req.resume == nil {
		state = h.storeTurn(ctx, conv, prompt, "")
		if state == nil || !state.Stored {
			reply.Conversation = state
			return reply
		}
	} else {
		state.Stored = true
		state.UserMessageID = req.resume.userMessageID
	}
	cp.userMessageID = state.UserMessageID
	reply.Conversation = state
	sid, owner, scope := conv.id, conv.scope, conv.turn
	user, err := h.currentAssistantUser(ctx)
	if err != nil {
		return reply
	}
	hireID, version := work.AssistantID, work.StateVersion
	validate := func(ctx context.Context) error {
		nowUser, userErr := h.currentAssistantUser(ctx)
		if userErr != nil || nowUser != user {
			return errAssistantWorkspaceScopeChanged
		}
		now, err := h.resolvePersonalAssistantContext(ctx)
		current, ready := conversationScope(now)
		if err != nil || !ready || current != owner || now.AssistantID != hireID || now.StateVersion != version {
			return errAssistantWorkspaceScopeChanged
		}
		if err = h.revalidateWorkspaceTurn(ctx, scope); err != nil {
			return err
		}
		record, err := h.Conversations.Get(ctx, sid)
		if err != nil || !owner.owns(record) {
			return errors.New("conversation changed")
		}
		p, m, err := h.resolveProvider()
		if err != nil || m != cp.model || p.Name() != cp.provider || !p.Capabilities().SupportsTools {
			return errors.New("default model changed")
		}
		return nil
	}
	writes := cp.writes
	cp.writes = nil
	req.Conversation = &HomeAssistantConversationRef{ID: sid}
	req.resume = cp
	// An existing research approval is single-use. Its result may be in the
	// transcript, but the approval itself cannot be resubmitted on a card press.
	if req.ResearchApproval != nil {
		req.Prompt = prompt
		req.Intent = intent
	}
	req.ResearchApproval = nil
	card, err := cards.SaveHQCard(ctx, owner.workspaceID, owner.agentName, sid, writes, cp.reads, validate, func(ctx context.Context, results []HQResult) HomeAssistantAskResponse {
		if len(results) != len(cp.positions) || validate(ctx) != nil {
			return HomeAssistantAskResponse{Response: "Your decision was saved. The conversation or its permissions changed; ask again."}
		}
		for i, result := range results {
			cp.messages[cp.positions[i]].Content = "Ori card outcome: " + result.State + ".\n" + hqReference(result.Text, nil)
			cp.settled = cp.settled || result.State != "Ran"
		}
		return h.Ask(ctx, req)
	})
	if err != nil {
		return reply
	}
	reply.WriteCard = card
	reply.Response = ""
	return reply
}
