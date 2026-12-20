package mailbox

import (
	"context"
	"errors"
	"time"
)

// New emails share the broker's sender, send policy and audit with replies,
// and nothing else. A reply proposal holds its content until a restart and is
// listed, edited and confirmed from HQ; a new email is never stored, listed or
// confirmable there. The broker keeps only what became of it, by the id of the
// review the person confirmed, so a second press, a replay or a second tab
// sends nothing and a reloaded page can still learn the result.

// ErrNewEmailUsed is a review that was already confirmed once.
var ErrNewEmailUsed = errors.New("mailbox: this email review was already used")

// NewEmailRetention is how long the outcome of a new email is kept.
const NewEmailRetention = 24 * time.Hour

// NewEmailRecord is all the broker keeps of a new email. It has no recipient,
// subject, message or file name.
type NewEmailRecord struct {
	ID string `json:"id"`
	// State is sending, sent, not_sent or unknown.
	State Delivery `json:"state"`
	// Reason is a fixed word, never provider text: why it was not sent, or
	// why its result is not known.
	Reason     string    `json:"reason,omitempty"`
	StartedAt  time.Time `json:"started_at"`
	FinishedAt time.Time `json:"finished_at,omitempty"`

	userID string
}

// Reasons a new email was not sent, or why its result is not known.
const (
	ReasonUnauthorized = "unauthorized" // HQ or its account changed
	ReasonChanged      = "changed"      // the caller's own checks failed
	ReasonExpired      = "expired"      // the account must be connected again
	ReasonPermission   = "permission"   // Gmail refused: the account may not send
	ReasonRateLimited  = "rate_limited"
	ReasonUnreachable  = "unreachable" // nothing complete reached Gmail
	ReasonTooSlow      = "too_slow"    // the time ran out before Gmail had all of it
	ReasonRefused      = "refused"     // any other refusal by Gmail
	ReasonDisconnected = "disconnected"
	ReasonInvalid      = "invalid" // the message could not be built
	ReasonLocal        = "local"   // Ori could not prepare the request
	ReasonInterrupted  = "interrupted"
)

// SendNew sends one new email once. id is the review the person confirmed: the
// first call claims it, and every later call with it sends nothing and gets
// ErrNewEmailUsed with what became of the first. workspaceID is Personal HQ's;
// the send policy is the reply's: that HQ, and the account its email binding
// names. prepare runs right before the message leaves this Mac: it checks
// again whatever the caller's review rests on and returns the message as it
// goes out. Its error means not sent and is returned as it is.
func (b *Broker) SendNew(ctx context.Context, userID, workspaceID, id, accountID string, prepare func(context.Context) (Account, NewEmail, error)) (NewEmailRecord, error) {
	if b == nil || b.authz == nil || prepare == nil {
		return NewEmailRecord{}, ErrBrokerUnconfigured
	}
	sender, ok := b.sender.(NewEmailSender)
	if !ok || id == "" {
		return NewEmailRecord{}, ErrBrokerUnconfigured
	}
	now := b.now().UTC()
	b.mu.Lock()
	if b.newEmails == nil {
		b.newEmails = map[string]*NewEmailRecord{}
	}
	for old, record := range b.newEmails {
		if record.State != DeliverySending && record.FinishedAt.Before(now.Add(-NewEmailRetention)) {
			delete(b.newEmails, old)
		}
	}
	if record, used := b.newEmails[id]; used {
		out := *record
		b.mu.Unlock()
		if out.userID != userID {
			return NewEmailRecord{}, ErrNewEmailUsed
		}
		return out, ErrNewEmailUsed
	}
	b.newEmails[id] = &NewEmailRecord{ID: id, State: DeliverySending, StartedAt: now, userID: userID}
	b.mu.Unlock()

	finished := false
	finish := func(state Delivery, reason string) NewEmailRecord {
		finished = true
		record := b.finishNew(id, state, reason)
		b.recordNew(record, workspaceID, accountID)
		return record
	}
	// A panic below must not leave the email "sending" for ever.
	defer func() {
		if !finished {
			finish(DeliveryUnknown, ReasonInterrupted)
		}
	}()

	if err := b.authz.AuthorizeSend(ctx, userID, workspaceID, ReplyPayload{AccountID: accountID}); err != nil {
		return finish(DeliveryNotSent, ReasonUnauthorized), ErrSendUnauthorized
	}
	account, email, err := prepare(ctx)
	if err != nil {
		return finish(DeliveryNotSent, ReasonChanged), err
	}
	if account.ID != accountID {
		return finish(DeliveryNotSent, ReasonUnauthorized), ErrSendUnauthorized
	}
	b.recordNew(NewEmailRecord{ID: id, State: DeliverySending, userID: userID}, workspaceID, accountID)
	_, err = sender.SendNew(ctx, account, email)
	switch {
	case err == nil:
		return finish(DeliverySent, ""), nil
	case errors.As(err, new(*NotSentError)):
		return finish(DeliveryNotSent, notSentReason(err)), err
	default:
		return finish(DeliveryUnknown, ""), ErrDeliveryUnknown
	}
}

// NewEmailOutcome says what became of a new email, for the user who sent it.
func (b *Broker) NewEmailOutcome(userID, id string) (NewEmailRecord, bool) {
	if b == nil {
		return NewEmailRecord{}, false
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	record, ok := b.newEmails[id]
	if !ok || record.userID != userID {
		return NewEmailRecord{}, false
	}
	return *record, true
}

func (b *Broker) finishNew(id string, state Delivery, reason string) NewEmailRecord {
	b.mu.Lock()
	defer b.mu.Unlock()
	record := b.newEmails[id]
	record.State = state
	record.Reason = reason
	record.FinishedAt = b.now().UTC()
	return *record
}

// recordNew audits a new email by its id and account only.
func (b *Broker) recordNew(record NewEmailRecord, workspaceID, accountID string) {
	if b.audit == nil {
		return
	}
	event := "new_send_attempted"
	switch record.State {
	case DeliverySent:
		event = "new_sent"
	case DeliveryNotSent:
		event = "new_not_sent"
	case DeliveryUnknown:
		event = "new_send_unknown"
	}
	b.audit.RecordSendEvent(SendAuditEvent{
		Event: event, UserID: record.userID, WorkspaceID: workspaceID, ProposalID: record.ID,
		AccountID: accountID, RecipientCount: 1, At: b.now().UTC(), Detail: record.Reason,
	})
}

func notSentReason(err error) string {
	switch {
	case errors.Is(err, ErrExpired):
		return ReasonExpired
	case errors.Is(err, ErrPermissionDenied):
		return ReasonPermission
	case errors.Is(err, ErrRateLimited):
		return ReasonRateLimited
	case errors.Is(err, ErrTimeout):
		return ReasonTooSlow
	case errors.Is(err, ErrUnreachable):
		return ReasonUnreachable
	case errors.Is(err, ErrLocalRequest):
		return ReasonLocal
	case errors.Is(err, ErrDisconnected):
		return ReasonDisconnected
	case errors.Is(err, ErrNewEmailAddress), errors.Is(err, ErrNewEmailSubject),
		errors.Is(err, ErrNewEmailBody), errors.Is(err, ErrNewEmailTooBig):
		return ReasonInvalid
	default:
		return ReasonRefused
	}
}
