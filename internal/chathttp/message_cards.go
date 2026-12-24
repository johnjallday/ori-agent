package chathttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/beeper"
	"github.com/johnjallday/ori-agent/internal/beeperhttp"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/vault"
)

// A message card is the chat's write card for one message to one person. Ori's
// code writes all of it. No model turn waits behind it: the card is the reply.
//
// The page may send back the words and which listed person, and nothing else.
// Who that person is at Beeper is only in memory here, never in the saved card
// or an answer.
//
// One card sends at most one message. The card is locked from the press to its
// end, and it is saved as Running before the request to Beeper leaves; only a
// certain "not sent" makes it Waiting again.
type pendingMessage struct {
	owner agenthttp.MessageCardOwner
	chats map[string]beeper.ChatRef // by the card's own key for a person
	// Which button made it, if one did.
	sayHi, birthday bool
	// asking is the press that waits for the person's yes on Beeper's page.
	asking *beeper.SendApproval
	// press numbers the presses that asked, so an answer finds only its own.
	press int
}

// letGo gives up a press that waits for Beeper's page, if there is one.
func (m *pendingMessage) letGo() {
	if m != nil && m.asking != nil {
		m.asking.GiveUp()
		m.asking = nil
	}
}

// SetMessageSender gives the message cards the connection they send through.
func (h *Handler) SetMessageSender(service *beeper.Service) { h.messages = service }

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
	message := &session.MessageCard{Asked: draft.Asked, Partial: draft.Partial, Text: text, MaxText: beeper.MaxText, Station: owner.Station, AsksBeeper: h.asksBeeper(ctx, owner.UserID)}
	pending := &pendingMessage{owner: owner, chats: map[string]beeper.ChatRef{}, sayHi: draft.SayHi, birthday: draft.Birthday}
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

// WaitingSayHi reports whether the conversation's waiting card is a Say hi to
// this chat already, so that a second press shows it again.
func (h *Handler) WaitingSayHi(conversationID string, to beeper.ChatRef) bool {
	return h.waitsFor(conversationID, to, func(m *pendingMessage) bool { return m.sayHi })
}

// WaitingBirthday reports the same of a birthday note.
func (h *Handler) WaitingBirthday(conversationID string, to beeper.ChatRef) bool {
	return h.waitsFor(conversationID, to, func(m *pendingMessage) bool { return m.birthday })
}

func (h *Handler) waitsFor(conversationID string, to beeper.ChatRef, from func(*pendingMessage) bool) bool {
	p := h.waitingCard(conversationID)
	if p == nil {
		return false
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.message != nil && from(p.message) && p.view.State == "Waiting" && p.message.chats[p.view.Message().Person] == to
}

func (h *Handler) asksBeeper(ctx context.Context, userID string) bool {
	return h.messages != nil && !h.messages.MaySend(ctx, userID)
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

// showMessage answers with the card, and with the address of Beeper's page
// while the card waits for it. That address is not saved. p.mu is held.
func showMessage(w http.ResponseWriter, p *pendingWriteCard) {
	answer := map[string]any{"write_card": p.viewCopy()}
	if p.message.asking != nil {
		answer["approval_url"] = p.message.asking.Page
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSONResponse(w, answer)
}

// refreshMessage brings a waiting card up to date: Beeper's page may have run
// out or been given up for another request, and another card may have got leave
// to send. p.mu is held.
func (h *Handler) refreshMessage(ctx context.Context, p *pendingWriteCard) {
	if p.view.State != "Waiting" {
		if h.saveMessage(ctx, p) { // its end could not be saved before
			h.forgetCard(p)
		}
		return
	}
	if asking := p.message.asking; asking != nil {
		if err := asking.Ended(); err != nil {
			h.notSent(ctx, p, err)
		}
		return
	}
	if asks := h.asksBeeper(ctx, p.message.owner.UserID); asks != p.view.Message().AsksBeeper {
		p.view.Message().AsksBeeper = asks
		h.saveMessage(ctx, p)
	}
}

func (h *Handler) saveMessage(ctx context.Context, p *pendingWriteCard) bool {
	return h.sessionStore.(session.WriteCardStore).SaveWriteCard(context.WithoutCancel(ctx), p.view, false) == nil
}

// answerMessage takes the person's decision on a waiting message card. p.mu is
// held.
func (h *Handler) answerMessage(w http.ResponseWriter, r *http.Request, p *pendingWriteCard, in cardAnswer) {
	// The press counts, whether or not its tab stays open.
	ctx := context.WithoutCancel(r.Context())
	if err := p.message.owner.Valid(ctx); errors.Is(err, agenthttp.ErrMessageOwnerChanged) {
		h.closeWaitingLocked(ctx, p, "Expired")
		showMessage(w, p)
		return
	} else if err != nil && in.Choice == "send" && p.message.asking == nil {
		if problem := p.take(in); problem != "" {
			orihttp.BadRequest(w, problem)
			return
		}
		h.stayOpen(ctx, p, uncheckedOwner, "")
		showMessage(w, p)
		return
	}
	switch in.Choice {
	case "decline":
		p.message.letGo()
		h.endMessage(ctx, p, session.MessageNotSent, "Not sent.")
	case "send":
		h.refreshMessage(ctx, p)
		if p.message.asking != nil {
			break // the press before this one still waits for Beeper's page
		}
		if problem := p.take(in); problem != "" {
			orihttp.BadRequest(w, problem)
			return
		}
		h.pressSend(ctx, r, p)
	default:
		orihttp.BadRequest(w, "Unknown decision")
		return
	}
	showMessage(w, p)
}

// uncheckedOwner is a press for which Ori could not read its own records.
const uncheckedOwner = "Ori could not check this conversation. Not sent. Press Send again."

// take puts the pressed words and person on the card, or says why they cannot
// be sent. p.mu is held.
func (p *pendingWriteCard) take(in cardAnswer) string {
	message := p.view.Message()
	text, person := message.Text, message.Person
	if in.Text != nil {
		text = beeper.CleanText(*in.Text)
	}
	if in.Person != nil {
		person = *in.Person
	}
	switch _, listed := p.message.chats[person]; {
	case person == "":
		return "Pick who it goes to. Nothing was sent."
	case !listed:
		return "This person is not on the card. Nothing was sent."
	case text == "":
		return "Write a message first. Nothing was sent."
	case utf8.RuneCountInString(text) > message.MaxText:
		return fmt.Sprintf("The message is longer than %d characters. Nothing was sent.", message.MaxText)
	}
	message.Text, message.Person = text, person
	return ""
}

// pressSend sends what is on the card, or asks Beeper for leave to send first.
// p.mu is held.
func (h *Handler) pressSend(ctx context.Context, r *http.Request, p *pendingWriteCard) {
	if h.messages == nil {
		h.notSent(ctx, p, beeper.ErrNotConnected)
		return
	}
	err := h.sendMessage(ctx, p)
	if !errors.Is(err, beeper.ErrMustAsk) {
		h.settle(ctx, p, err)
		return
	}
	address, ok := beeperhttp.CallbackAddress(r)
	if !ok {
		line := "Ori can’t ask Beeper from here. Not sent."
		if address != "" {
			line += " Open " + address + " on this Mac and press Send there."
		}
		h.stayOpen(ctx, p, line, "")
		return
	}
	p.message.press++
	press := p.message.press
	asking, err := h.messages.AskToSend(ctx, p.message.owner.UserID, address, func(ctx context.Context, err error) {
		h.approved(ctx, p, press, err)
	})
	if err != nil {
		h.notSent(ctx, p, err)
		return
	}
	p.message.asking = asking
	message := p.view.Message()
	message.Asking, message.AsksBeeper, message.Line, message.Fix = true, true, "", ""
	h.saveMessage(ctx, p)
}

// approved is the answer from Beeper's page to one press. It lets go that
// press's message, as it was pressed, and nothing else.
func (h *Handler) approved(ctx context.Context, p *pendingWriteCard, press int, err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.view.State != "Waiting" || p.message.asking == nil || p.message.press != press {
		return // cancelled, withdrawn or expired meanwhile
	}
	owner := p.message.owner.Valid(ctx)
	if h.managerGuard.Check(p.view.WorkspaceID) != nil || errors.Is(owner, agenthttp.ErrMessageOwnerChanged) {
		h.closeWaitingLocked(ctx, p, "Expired")
		return
	}
	p.message.asking = nil
	if owner != nil {
		h.stayOpen(ctx, p, uncheckedOwner, "")
		return
	}
	if err == nil {
		err = h.sendMessage(ctx, p)
	}
	h.settle(ctx, p, err)
}

// sendMessage makes the one attempt. The card is saved as Running right before
// the request leaves, so nothing that happens later can send it again.
func (h *Handler) sendMessage(ctx context.Context, p *pendingWriteCard) error {
	message := p.view.Message()
	moved, err := h.messages.Send(ctx, p.message.owner.UserID, p.message.chats[message.Person], message.Text, func() error {
		p.view.State, p.view.Calls[0].State = "Running", "Running"
		message.Line, message.Fix, message.Asking = "", "", false
		if !h.saveMessage(ctx, p) {
			return errors.New("the card could not be saved")
		}
		return nil
	})
	if err == nil && moved {
		return errMoved
	}
	return err
}

// errMoved is a message that Beeper took into another chat of the same person,
// so the card does not name the app.
var errMoved = errors.New("sent in another chat of the same person")

// settle writes how an attempt ended on the card. p.mu is held.
func (h *Handler) settle(ctx context.Context, p *pendingWriteCard, err error) {
	message := p.view.Message()
	to := ""
	for _, person := range message.People {
		if person.Key == message.Person {
			to = person.Name
			if err == nil {
				to += " on " + person.App
			}
		}
	}
	switch {
	case err == nil, errors.Is(err, errMoved):
		// The Contacts list says "Today" from here on, whatever Beeper's date does.
		if err := h.messages.NoteSent(ctx, p.message.owner.UserID, p.message.chats[message.Person]); err != nil {
			logger.Warn("The Contacts list does not know of a sent message", logger.Fields{"error": err.Error()})
		}
		h.endMessage(ctx, p, session.MessageSent, "Sent to "+to+".")
	case errors.Is(err, beeper.ErrUnclear):
		h.endMessage(ctx, p, session.MessageUnknown, session.MessageUnclear)
	case errors.Is(err, beeper.ErrUndelivered):
		h.endMessage(ctx, p, session.MessageUnknown, "Beeper took it, but says it was not delivered. Look in Beeper.")
	default:
		h.notSent(ctx, p, err)
	}
}

// notSent keeps the card open after a press that certainly sent nothing.
func (h *Handler) notSent(ctx context.Context, p *pendingWriteCard, err error) {
	line, fix := notSentLine(err)
	h.stayOpen(ctx, p, line, fix)
}

func (h *Handler) stayOpen(ctx context.Context, p *pendingWriteCard, line, fix string) {
	p.message.asking = nil
	message := p.view.Message()
	p.view.State, p.view.Calls[0].State = "Waiting", "Waiting"
	message.Line, message.Fix, message.Asking = line, fix, false
	message.AsksBeeper = h.asksBeeper(ctx, p.message.owner.UserID)
	h.saveMessage(ctx, p)
}

// notSentLine is why nothing was sent, in Ori's words, and what helps.
func notSentLine(err error) (line, fix string) {
	var long beeper.TooLongError
	switch {
	case errors.Is(err, beeper.ErrClosed):
		return "Beeper isn’t open. Not sent.", session.MessageFixOpen
	case errors.Is(err, beeper.ErrSlow):
		return "Beeper isn’t answering. Not sent. Try again in a moment.", ""
	case errors.Is(err, beeper.ErrUnexpected):
		return "Beeper answered in a way Ori doesn’t understand. Not sent.", ""
	case errors.Is(err, vault.ErrVaultLocked):
		return "The vault with your Beeper connection is locked. Not sent.", session.MessageFixUnlock
	case errors.Is(err, beeper.ErrTokenRefused):
		return "Beeper’s approval ran out or was removed. Not sent. Reconnect Beeper in the Contacts station, then press Send.", session.MessageFixStation
	case errors.Is(err, beeper.ErrNotConnected):
		return "Beeper isn’t connected any more. Not sent. Connect it in the Contacts station, then press Send.", session.MessageFixStation
	case errors.Is(err, beeper.ErrNotChosen), errors.Is(err, beeper.ErrNoAccounts):
		return "This account is no longer chosen in the Contacts station. Not sent.", session.MessageFixStation
	case errors.Is(err, beeper.ErrNoLongerSends), errors.Is(err, beeper.ErrMustAsk):
		return "Beeper no longer lets Ori send. Not sent. Press Send to ask Beeper again.", ""
	case errors.Is(err, beeper.ErrChatGone):
		return "This chat is no longer in Beeper. Not sent.", ""
	case errors.Is(err, beeper.ErrChatChanged):
		return "This is no longer a chat with only this person. Not sent.", ""
	case errors.Is(err, beeper.ErrChatReadOnly):
		return "This chat takes no messages. Not sent.", ""
	case errors.As(err, &long):
		return fmt.Sprintf("This chat takes at most %d characters. Not sent.", long.Max), ""
	case errors.Is(err, beeper.ErrRefused):
		return "Beeper refused the message. Not sent.", ""
	case errors.Is(err, beeper.ErrSaidNo):
		return "You said no in Beeper. Not sent.", ""
	case errors.Is(err, beeper.ErrNoAnswer):
		return "Nobody approved Ori in Beeper in time. Not sent.", ""
	case errors.Is(err, beeper.ErrGivenUp), errors.Is(err, beeper.ErrReplaced):
		return "Another request to Beeper took over. Not sent.", ""
	case errors.Is(err, beeper.ErrWrongAccess):
		return "Beeper did not give Ori exactly reading and sending, so Ori did not keep it. Not sent.", ""
	case errors.Is(err, beeper.ErrNotKept):
		return "Ori could not open the vault it keeps sign-ins in. Not sent.", ""
	case errors.Is(err, beeper.ErrIncomplete):
		return "Beeper did not finish the approval. Not sent.", ""
	default:
		logger.Warn("A message card could not be sent", logger.Fields{"error": err.Error()})
		return "Ori could not send this. Not sent.", ""
	}
}

// endMessage closes the card for good. If that cannot be saved the card stays
// in memory, so a look at it still says how it ended and saves it then. Until
// one does, the saved card says that Ori could not tell. p.mu is held.
func (h *Handler) endMessage(ctx context.Context, p *pendingWriteCard, state, line string) {
	p.view.State, p.view.Calls[0].State = state, state
	message := p.view.Message()
	message.Line, message.Fix, message.Asking, message.AsksBeeper = line, "", false, false
	if h.saveMessage(ctx, p) {
		h.forgetCard(p)
	} else {
		logger.Warn("How a message card ended could not be saved", logger.Fields{"state": state})
	}
}
