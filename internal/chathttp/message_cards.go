package chathttp

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/beeper"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/session"
)

// A message card is the chat's write card for one message to one person. Ori's
// code writes all of it. No model turn waits behind it: the card is the reply.
//
// The page may send back the words and which listed person, and nothing else.
// Who that person is at Beeper is only in memory here, never in the saved card
// or an answer.
type pendingMessage struct {
	owner agenthttp.MessageCardOwner
	chats map[string]beeper.ChatRef // by the card's own key for a person
}

// SaveMessageCard shows a message as the conversation's waiting card. It sends
// nothing. The assistant's tool uses it, and a button for one known person can.
func (h *Handler) SaveMessageCard(ctx context.Context, owner agenthttp.MessageCardOwner, draft agenthttp.MessageDraft) (*session.WriteCard, error) {
	text := beeper.CleanText(draft.Text)
	if len(draft.People) == 0 || text == "" || utf8.RuneCountInString(text) > beeper.MaxText || owner.Valid == nil || owner.UserID == "" {
		return nil, errors.New("not a message to a person")
	}
	if err := owner.Valid(ctx); err != nil {
		return nil, err
	}
	message := &session.MessageCard{Asked: draft.Asked, Partial: draft.Partial, Text: text, MaxText: beeper.MaxText}
	pending := &pendingMessage{owner: owner, chats: map[string]beeper.ChatRef{}}
	for _, person := range draft.People {
		shown := session.MessagePerson{Key: uuid.NewString(), Name: person.Name, App: person.App}
		if at := person.LastTalked; !at.IsZero() {
			shown.LastTalked = &at
		}
		message.People = append(message.People, shown)
		pending.chats[shown.Key] = person.Chat
	}
	if len(message.People) == 1 {
		message.Person = message.People[0].Key
	}
	return h.holdCard(ctx, &pendingWriteCard{
		message: pending,
		route:   normalizedChatRouteContext{WorkspaceID: owner.WorkspaceID},
		batch:   ExecuteToolCallsResult{waiting: &waitingWrites{}},
		view: session.WriteCard{
			ID: uuid.NewString(), SessionID: owner.SessionID, WorkspaceID: owner.WorkspaceID, Agent: owner.Agent,
			State: "Waiting", ServerReads: slices.Clone(draft.Reads),
			Calls: []session.WriteCardCall{{State: "Waiting", Message: message}},
		},
	})
}

// viewCopy is the card as it is now, safe to hand out while it may change.
func (p *pendingWriteCard) viewCopy() *session.WriteCard {
	view := p.view
	view.Calls = slices.Clone(view.Calls)
	for i, call := range view.Calls {
		if call.Message != nil {
			message := *call.Message
			view.Calls[i].Message = &message
		}
	}
	return &view
}

// answerMessage takes the person's decision on a waiting message card. p.mu is
// held.
func (h *Handler) answerMessage(w http.ResponseWriter, r *http.Request, p *pendingWriteCard, in cardAnswer) {
	ctx := r.Context()
	if err := p.message.owner.Valid(ctx); err != nil {
		h.closeWaitingLocked(ctx, p, "Expired")
		writeJSONResponse(w, map[string]any{"write_card": p.viewCopy()})
		return
	}
	if in.Choice != "decline" {
		orihttp.BadRequest(w, "Unknown decision")
		return
	}
	h.endMessage(ctx, p, session.MessageNotSent, "Not sent.")
	writeJSONResponse(w, map[string]any{"write_card": p.viewCopy()})
}

// endMessage closes the card for good. p.mu is held.
func (h *Handler) endMessage(ctx context.Context, p *pendingWriteCard, state, line string) {
	p.view.State, p.view.Calls[0].State, p.view.Calls[0].Message.Line = state, state, line
	_ = h.sessionStore.(session.WriteCardStore).SaveWriteCard(context.WithoutCancel(ctx), p.view, false)
	h.forgetCard(p)
}
