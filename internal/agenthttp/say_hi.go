package agenthttp

import (
	"context"
	"errors"
	"strings"
	"unicode"

	"github.com/johnjallday/ori-agent/internal/beeper"
	"github.com/johnjallday/ori-agent/internal/beeperhttp"
)

// sayHiTitle names a conversation that a Say hi had to start. It holds no name:
// a person's name is other people's text.
const sayHiTitle = "Say hi"

var errNoSayHi = errors.New("the message could not be put in the assistant's conversation")

// SayHiReady reports whether a Say hi can open a card, and if not, why and what
// helps.
func (h *HomeAssistantAskHandler) SayHiReady(ctx context.Context) beeperhttp.SayHi {
	work, err := h.resolvePersonalAssistantContext(ctx)
	if err != nil {
		return beeperhttp.SayHi{Line: "Ori could not check your assistant, so there is no Say hi just now."}
	}
	switch _, scoped := conversationScope(work); {
	case !scoped:
		hire := personalAssistantSetupGuidance(work)
		return beeperhttp.SayHi{Line: "Say hi needs an assistant.", Label: hire.Label, Href: hire.Href}
	case work.State == "paused":
		return beeperhttp.SayHi{Line: "Your assistant is paused, so there is no Say hi until you resume it."}
	}
	return beeperhttp.SayHi{Ready: true}
}

// SayHi puts a short start to one person on the message card, in the
// assistant's most recent conversation, and returns that conversation. key is a
// row of the Contacts list and all that the press says. No model runs, and what
// is stored holds no words as the person's own. It sends nothing.
//
// The Contacts station uses it, and any other button for one person on the list
// can.
func (h *HomeAssistantAskHandler) SayHi(ctx context.Context, key string) (conversationID string, err error) {
	ctx = context.WithoutCancel(ctx) // the press counts, whether or not its tab stays open
	h.sayingHi.Lock()                // two quick presses are one card
	defer h.sayingHi.Unlock()

	if ready := h.SayHiReady(ctx); !ready.Ready {
		return "", beeperhttp.SayHiRefusal(ready.Line)
	}
	cards, ok := h.HQConnections.(MessageCardBroker)
	if !ok || h.Contacts == nil || h.Conversations == nil {
		return "", errNoSayHi
	}
	user, err := h.currentAssistantUser(ctx)
	if err != nil {
		return "", err
	}
	person, err := h.Contacts.PersonToWrite(ctx, user, key)
	if err != nil {
		return "", err
	}
	work, err := h.resolvePersonalAssistantContext(ctx)
	if err != nil {
		return "", err
	}
	scope, ok := conversationScope(work)
	if !ok {
		return "", errNoSayHi
	}
	recent, err := h.Conversations.List(ctx, scope.workspaceID, scope.agentName, 1)
	if err != nil {
		return "", err
	}
	started := len(recent) == 0
	if started {
		record, err := h.Conversations.Create(ctx, scope.workspaceID, scope.agentName, sayHiTitle)
		if err != nil {
			return "", err
		}
		recent = append(recent, record)
	}
	conversationID = recent[0].ID
	if cards.WaitingSayHi(conversationID, person.Chat) {
		return conversationID, nil
	}
	_, err = cards.SaveMessageCard(ctx, h.messageCardOwner(user, scope, work, conversationID), MessageDraft{
		People: []beeper.Person{person}, Text: sayHiText(person.Name), SayHi: true,
	})
	if err != nil && started {
		_ = h.Conversations.Discard(ctx, conversationID)
	}
	return conversationID, err
}

// sayHiText is the start of a message in Ori's own words. The person changes it
// on the card.
func sayHiText(name string) string {
	hey := "Hey"
	for word := range strings.FieldsSeq(name) {
		word = strings.TrimFunc(word, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsMark(r) })
		if word != "" {
			hey += " " + word
			break
		}
	}
	return hey + ", it's been a while. How are you doing?"
}

// messageCardOwner is whose card a message is: this person's and this hire's, in
// this conversation. A typed request and a Say hi are checked by it alike.
func (h *HomeAssistantAskHandler) messageCardOwner(user string, owner personalAssistantConversationScope, work *PersonalAssistantWorkContext, conversationID string) MessageCardOwner {
	hireID := work.AssistantID
	valid := func(ctx context.Context) error {
		now, err := h.currentAssistantUser(ctx)
		if err != nil || now != user {
			return errAssistantWorkspaceScopeChanged
		}
		current, err := h.resolvePersonalAssistantContext(ctx)
		if err != nil {
			return err
		}
		scope, ready := conversationScope(current)
		if !ready || scope != owner || current.AssistantID != hireID {
			return errAssistantWorkspaceScopeChanged
		}
		record, err := h.Conversations.Get(ctx, conversationID)
		if err != nil && !errors.Is(err, ErrPersonalAssistantConversationNotFound) {
			return err
		}
		if err != nil || !owner.owns(record) {
			return errAssistantWorkspaceScopeChanged
		}
		return nil
	}
	return MessageCardOwner{WorkspaceID: owner.workspaceID, Agent: owner.agentName, SessionID: conversationID, UserID: user, Station: h.contactsStation(work), Valid: valid}
}
