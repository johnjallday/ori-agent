package beeper

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/vault"
)

// This file is the one place where Ori changes anything in Beeper: it posts the
// text of one message to one chat. Beeper's "write" allows more (editing,
// deleting, reactions, archiving, reminders); there is no code for any of it.

// scopeSend is what a Send press asks Beeper for. Nothing else asks for it.
const scopeSend = scopeRead + " write"

const (
	// lookWindow is how long Ori watches what the app behind Beeper says about a
	// message that Beeper took.
	lookWindow = 5 * time.Second
	lookEvery  = 500 * time.Millisecond
)

// Why a message was not sent. After any of these, and after ErrClosed,
// ErrTokenRefused, ErrNotConnected, ErrNoAccounts or a locked vault, it is
// certain that nothing went to anybody.
var (
	// ErrMustAsk means the connection only reads: the person has to say yes on
	// Beeper's page first.
	ErrMustAsk = errors.New("beeper: the connection does not send")
	// ErrNoLongerSends means Beeper refused a connection that was to send.
	ErrNoLongerSends = errors.New("beeper: the connection no longer sends")
	ErrNotChosen     = errors.New("beeper: the account of this chat is not chosen")
	ErrChatGone      = errors.New("beeper: the chat is not there")
	ErrChatChanged   = errors.New("beeper: no longer a chat with one person")
	ErrChatReadOnly  = errors.New("beeper: the chat takes no messages")
	ErrRefused       = errors.New("beeper: the message was refused")
	ErrNotClaimed    = errors.New("beeper: the send could not be recorded")
	ErrEmptyText     = errors.New("beeper: the message has no words")
)

// Two ways a send ends without Ori knowing that the message arrived. Neither
// may be tried again.
var (
	ErrUnclear     = errors.New("beeper: no telling whether the message was sent")
	ErrUndelivered = errors.New("beeper: taken, then reported as not delivered")
)

// TooLongError is a message longer than the chat takes.
type TooLongError struct{ Max int }

func (e TooLongError) Error() string {
	return fmt.Sprintf("beeper: the message is longer than %d characters", e.Max)
}

// openChat is a chat as Beeper answers for one chat.
type openChat struct {
	reportedChat
	ReadOnly     bool `json:"isReadOnly"`
	Capabilities struct {
		MaxTextLength int `json:"maxTextLength"`
	} `json:"capabilities"`
}

func maySend(login vault.BeeperLogin) bool {
	return tokenFacts{Scope: login.Scope}.exactly(scopeSend)
}

// MaySend reports whether the connection may send, as far as Ori knows. It asks
// Beeper nothing.
func (s *Service) MaySend(ctx context.Context, userID string) bool {
	login, err := s.connected(ctx, userID)
	return err == nil && maySend(login)
}

// Send posts text to one chat, at most once. Only the person's press on a card
// may lead here.
//
// It first checks what the card knew: the connection, the ticked account and
// that the chat is still a chat with one person. claim is called last, right
// before the request leaves, and stops the send by failing. A nil error means
// that Beeper took the message. moved is true when Beeper put it in another
// chat of the same person, so in another app perhaps.
//
// ErrUnclear and ErrUndelivered come only after claim. Every other error means
// that nothing was sent.
func (s *Service) Send(ctx context.Context, userID string, to ChatRef, text string, claim func() error) (moved bool, err error) {
	if strings.TrimSpace(text) == "" {
		return false, ErrEmptyText
	}
	login, err := s.connected(ctx, userID)
	if err != nil {
		return false, err
	}
	if !slices.ContainsFunc(login.Accounts, func(a vault.BeeperAccount) bool { return a.ID == to.account }) {
		return false, ErrNotChosen
	}
	credential := credentialOf(login)
	most, err := s.client.checkChat(ctx, credential, to)
	if errors.Is(err, ErrTokenRefused) {
		s.markRefused(ctx, userID, login.Token)
	}
	if err != nil {
		return false, err
	}
	if utf8.RuneCountInString(text) > most {
		return false, TooLongError{Max: most}
	}
	if !maySend(login) {
		return false, ErrMustAsk
	}
	if err := claim(); err != nil {
		return false, ErrNotClaimed
	}
	moved, err = s.client.post(ctx, credential, to, text)
	switch {
	case errors.Is(err, ErrTokenRefused):
		s.markRefused(ctx, userID, login.Token)
	case errors.Is(err, ErrNoLongerSends):
		s.readsOnly(ctx, userID, login.Token)
	}
	return moved, err
}

// readsOnly remembers that Beeper no longer lets a token send, so that the next
// Send asks the person again.
func (s *Service) readsOnly(ctx context.Context, userID, token string) {
	s.writing.Lock()
	defer s.writing.Unlock()
	_ = s.store.UpdateBeeperLogin(ctx, userID, func(login *vault.BeeperLogin) bool {
		if login.Token != token {
			return false
		}
		login.Scope = scopeRead
		return true
	})
}

func chatPath(to ChatRef) string { return "/v1/chats/" + url.PathEscape(to.chat) }

// checkChat makes sure that to is still a chat with one person, and returns how
// long a message to it may be.
func (c *Client) checkChat(ctx context.Context, credential Credential, to ChatRef) (most int, err error) {
	got, err := c.send(ctx, c.requestTimeout, request{method: http.MethodGet, path: chatPath(to), credential: &credential})
	if err != nil {
		return 0, err
	}
	switch got.status {
	case http.StatusUnauthorized:
		return 0, ErrTokenRefused
	case http.StatusNotFound, http.StatusGone:
		return 0, ErrChatGone
	}
	var chat openChat
	if !got.ok() || json.Unmarshal(got.body, &chat) != nil || chat.ID == "" {
		return 0, ErrUnexpected
	}
	if chat.ID != to.chat || chat.AccountID != to.account || !chat.oneToOne() {
		return 0, ErrChatChanged
	}
	if chat.ReadOnly {
		return 0, ErrChatReadOnly
	}
	most = MaxText
	if limit := chat.Capabilities.MaxTextLength; limit > 0 {
		most = min(most, limit)
	}
	return most, nil
}

// post is the one request of Ori's that writes. It is made once: the transport
// keeps no connection open, so net/http has none to try again on.
//
// Beeper answers with a pending ID before the app behind it has confirmed. That
// answer is what "sent" stands on; a short look afterwards can only take it
// back.
func (c *Client) post(ctx context.Context, credential Credential, to ChatRef, text string) (moved bool, err error) {
	body, err := json.Marshal(map[string]string{"text": text})
	if err != nil {
		return false, ErrRefused
	}
	got, err := c.send(ctx, c.requestTimeout, request{
		method: http.MethodPost, path: chatPath(to) + "/messages", contentType: "application/json", body: body, credential: &credential,
	})
	switch {
	case errors.Is(err, ErrClosed), errors.Is(err, ErrTokenRefused):
		return false, err // the request never left
	case err != nil:
		return false, ErrUnclear
	case !got.ok():
		return false, refusalOf(got)
	}
	var taken struct {
		Chat    string `json:"chatID"`
		Pending string `json:"pendingMessageID"`
	}
	if json.Unmarshal(got.body, &taken) != nil || taken.Chat == "" || taken.Pending == "" {
		return false, ErrUnclear
	}
	if c.undelivered(ctx, credential, taken.Chat, taken.Pending) {
		return false, ErrUndelivered
	}
	return taken.Chat != to.chat, nil
}

// refusalOf tells Beeper's own no from everything that leaves the end open.
func refusalOf(got answer) error {
	switch {
	case got.status < 400 || got.status >= 500 || !isRefusal(got):
		return ErrUnclear
	case got.status == http.StatusRequestTimeout, got.status == http.StatusConflict:
		return ErrUnclear
	case got.status == http.StatusUnauthorized:
		return ErrTokenRefused
	case got.status == http.StatusForbidden:
		return ErrNoLongerSends
	case got.status == http.StatusNotFound, got.status == http.StatusGone:
		return ErrChatGone
	default:
		return ErrRefused
	}
}

// undelivered watches a message that Beeper took for a moment, and is true only
// when Beeper says that it failed. It takes the state and nothing else: the
// message in that answer has no field here.
func (c *Client) undelivered(ctx context.Context, credential Credential, chat, message string) bool {
	ctx, cancel := context.WithTimeout(ctx, c.lookWindow)
	defer cancel()
	path := chatPath(ChatRef{chat: chat}) + "/messages/" + url.PathEscape(message)
	for {
		got, err := c.send(ctx, c.requestTimeout, request{method: http.MethodGet, path: path, credential: &credential})
		var report struct {
			SendStatus struct {
				Status string `json:"status"`
			} `json:"sendStatus"`
		}
		if err != nil || !got.ok() || json.Unmarshal(got.body, &report) != nil {
			return false
		}
		if strings.HasPrefix(report.SendStatus.Status, "FAIL") {
			return true
		}
		if report.SendStatus.Status != "PENDING" {
			return false
		}
		select {
		case <-ctx.Done():
			return false
		case <-time.After(lookEvery):
		}
	}
}

// How a request to send ended on Beeper's page, when it did not end in a yes.
// Nothing was sent then, and the connection is what it was.
var (
	ErrSaidNo      = errors.New("beeper: the person said no")
	ErrNoAnswer    = errors.New("beeper: nobody answered in time")
	ErrGivenUp     = errors.New("beeper: the request was given up")
	ErrWrongAccess = errors.New("beeper: the token does not read and send, or does more")
	ErrNotKept     = errors.New("beeper: the vault did not take the token")
	ErrIncomplete  = errors.New("beeper: the sign-in was not finished")
)

func endOf(notice Notice) error {
	switch notice {
	case "":
		return nil
	case NoticeRefused:
		return ErrSaidNo
	case NoticeTooMuch:
		return ErrWrongAccess
	case NoticeNotKept:
		return ErrNotKept
	default:
		return ErrIncomplete
	}
}

// SendApproval is one Send press that waits for the person's yes on Beeper's
// page.
type SendApproval struct {
	// Page is the address of Beeper's page for this request.
	Page string

	service *Service
	userID  string
	request *approvalRequest
}

// AskToSend asks for a connection that reads and sends, for one press. then is
// called once, by the answer to this very request: with nil when the new
// connection is in place, else with why not. It is not called when the request
// is given up or runs out; Ended says so.
//
// The connection that reads stays as it is until the new one replaces it.
func (s *Service) AskToSend(ctx context.Context, userID, redirectURI string, then func(context.Context, error)) (*SendApproval, error) {
	if _, err := s.connected(ctx, userID); err != nil {
		return nil, err
	}
	s.mu.Lock()
	p := s.person(userID)
	round := begin(p)
	s.mu.Unlock()
	asked := &approvalRequest{scope: scopeSend, then: then}
	page, err := s.ask(ctx, p, round, redirectURI, asked)
	if err != nil {
		return nil, err
	}
	return &SendApproval{Page: page, service: s, userID: userID, request: asked}, nil
}

// Ended is nil while the request waits, and says why once it is over without a
// yes.
func (a *SendApproval) Ended() error {
	a.service.mu.Lock()
	defer a.service.mu.Unlock()
	a.service.expire(a.service.person(a.userID))
	return a.request.ended
}

// GiveUp ends the request; its answer changes nothing any more.
func (a *SendApproval) GiveUp() {
	a.service.mu.Lock()
	defer a.service.mu.Unlock()
	if p := a.service.person(a.userID); p.waiting == a.request || p.finishing == a.request {
		begin(p)
	}
}
