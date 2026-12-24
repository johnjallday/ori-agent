package agenthttp

import (
	"context"
	"errors"
	"strings"
	"unicode"

	"github.com/johnjallday/ori-agent/internal/beeper"
	"github.com/johnjallday/ori-agent/internal/beeperhttp"
)

// These name a conversation that a button had to start. They hold no name: a
// person's name is other people's text.
const (
	sayHiTitle    = "Say hi"
	birthdayTitle = "Birthday note"
)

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
// The Contacts station and today's brief use it.
func (h *HomeAssistantAskHandler) SayHi(ctx context.Context, key string) (conversationID string, err error) {
	return h.startNote(ctx, key, sayHiTitle, MessageCardBroker.WaitingSayHi, func(name string) MessageDraft {
		return MessageDraft{Text: sayHiText(name), SayHi: true}
	})
}

// BirthdayNote is a Say hi with birthday wishes. early means that the day is
// still to come.
func (h *HomeAssistantAskHandler) BirthdayNote(ctx context.Context, key string, early bool) (conversationID string, err error) {
	return h.startNote(ctx, key, birthdayTitle, MessageCardBroker.WaitingBirthday, func(name string) MessageDraft {
		return MessageDraft{Text: birthdayText(name, early), Birthday: true}
	})
}

// startNote makes the card of a button, or finds the one that waits from an
// earlier press of the same button.
func (h *HomeAssistantAskHandler) startNote(ctx context.Context, key, title string, waits func(MessageCardBroker, string, beeper.ChatRef) bool, draft func(name string) MessageDraft) (conversationID string, err error) {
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
		record, err := h.Conversations.Create(ctx, scope.workspaceID, scope.agentName, title)
		if err != nil {
			return "", err
		}
		recent = append(recent, record)
	}
	conversationID = recent[0].ID
	if waits(cards, conversationID, person.Chat) {
		return conversationID, nil
	}
	note := draft(person.Name)
	note.People = []beeper.Person{person}
	_, err = cards.SaveMessageCard(ctx, h.messageCardOwner(user, scope, work, conversationID), note)
	if err != nil && started {
		_ = h.Conversations.Discard(ctx, conversationID)
	}
	return conversationID, err
}

// sayHiText is the start of a message in Ori's own words. The person changes it
// on the card.
func sayHiText(name string) string {
	hey := "Hey"
	if first := firstWord(name); first != "" {
		hey += " " + first
	}
	return hey + ", it's been a while. How are you doing?"
}

// birthdayText is the same for a birthday, today or still to come.
func birthdayText(name string, early bool) string {
	wish := "Happy birthday"
	if early {
		wish = "Happy early birthday"
	}
	if first := firstWord(name); first != "" {
		wish += ", " + first
	}
	return wish + "! Hope you have a lovely day."
}

// firstWord is the first word of a name that has a letter, without what stands
// around it.
func firstWord(name string) string {
	for word := range strings.FieldsSeq(name) {
		word = strings.TrimFunc(word, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsMark(r) })
		if word != "" {
			return word
		}
	}
	return ""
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
