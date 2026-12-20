package mailbox

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

// bothSender sends replies and new emails, as the Gmail provider does.
type bothSender struct {
	fakeSender
	mu     sync.Mutex
	news   []NewEmail
	newErr error
	hold   chan struct{} // when set, a new send waits for it
}

func (s *bothSender) SendNew(ctx context.Context, a Account, e NewEmail) (SendResult, error) {
	if s.hold != nil {
		<-s.hold
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.news = append(s.news, e)
	if s.newErr != nil {
		return SendResult{}, s.newErr
	}
	return SendResult{ProviderMessageID: "new-1"}, nil
}

func (s *bothSender) newCount() int { s.mu.Lock(); defer s.mu.Unlock(); return len(s.news) }

func sampleNewEmail() NewEmail {
	return NewEmail{
		FromName: "Jamie Lee", FromAddress: "jamie@example.com", To: "sarah@example.com",
		Subject: "Approval requested for Northstar invoice #1042", Body: "Could you approve it?",
	}
}

func newEmailFixture() (*Broker, *bothSender, *fakeAuthz, *fakeAudit) {
	s, a, au := &bothSender{}, &fakeAuthz{}, &fakeAudit{}
	return NewBroker(s, a, au), s, a, au
}

func prepared(e NewEmail) func(context.Context) (Account, NewEmail, error) {
	return func(context.Context) (Account, NewEmail, error) {
		return Account{ID: "acct-1", EmailAddress: e.FromAddress}, e, nil
	}
}

func TestBrokerSendNewSendsOnceAndKeepsNoContent(t *testing.T) {
	b, sender, _, audit := newEmailFixture()
	record, err := b.SendNew(context.Background(), "u1", "hq-1", "review-1", "acct-1", prepared(sampleNewEmail()))
	if err != nil || record.State != DeliverySent {
		t.Fatalf("SendNew = %+v, %v; want sent", record, err)
	}
	again, err := b.SendNew(context.Background(), "u1", "hq-1", "review-1", "acct-1", prepared(sampleNewEmail()))
	if !errors.Is(err, ErrNewEmailUsed) || again.State != DeliverySent {
		t.Fatalf("second SendNew = %+v, %v; want the first result and ErrNewEmailUsed", again, err)
	}
	if sender.newCount() != 1 {
		t.Fatalf("sent %d messages, want 1", sender.newCount())
	}
	// Nothing of the content stays: not in the outcome, the audit, or the reply list.
	got, ok := b.NewEmailOutcome("u1", "review-1")
	if !ok || got.State != DeliverySent {
		t.Fatalf("outcome = %+v, %v", got, ok)
	}
	kept, _ := json.Marshal(got)
	logged, _ := json.Marshal(audit.events)
	for _, secret := range []string{"sarah@", "Northstar", "approve", "Jamie"} {
		if strings.Contains(string(kept), secret) || strings.Contains(string(logged), secret) {
			t.Fatalf("%q was kept: outcome %s, audit %s", secret, kept, logged)
		}
	}
	if list := b.ListProposals("u1"); len(list) != 0 {
		t.Fatalf("a new email showed up among reply proposals: %+v", list)
	}
	if _, err := b.ConfirmSend(context.Background(), "u1", "review-1", ""); !errors.Is(err, ErrProposalNotFound) {
		t.Fatalf("reply confirm of a new email = %v, want ErrProposalNotFound", err)
	}
	if _, ok := b.NewEmailOutcome("u2", "review-1"); ok {
		t.Fatal("another user learned the outcome")
	}
}

func TestBrokerSendNewConcurrentPressesSendOnce(t *testing.T) {
	b, sender, _, _ := newEmailFixture()
	sender.hold = make(chan struct{})
	var wg sync.WaitGroup
	var mu sync.Mutex
	used := 0
	for range 10 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := b.SendNew(context.Background(), "u1", "hq-1", "review-1", "acct-1", prepared(sampleNewEmail()))
			if errors.Is(err, ErrNewEmailUsed) {
				mu.Lock()
				used++
				mu.Unlock()
			}
		}()
	}
	// Every other press is refused while the first is still sending.
	deadline := time.Now().Add(5 * time.Second)
	for {
		mu.Lock()
		n := used
		mu.Unlock()
		if n == 9 || time.Now().After(deadline) {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if got, _ := b.NewEmailOutcome("u1", "review-1"); got.State != DeliverySending {
		t.Fatalf("while sending, outcome = %+v", got)
	}
	close(sender.hold)
	wg.Wait()
	if sender.newCount() != 1 || used != 9 {
		t.Fatalf("sent %d, refused %d; want 1 and 9", sender.newCount(), used)
	}
}

func TestBrokerSendNewChecksBeforeSending(t *testing.T) {
	changed := errors.New("the file changed")
	cases := []struct {
		name    string
		authz   error
		prepare func(context.Context) (Account, NewEmail, error)
		want    error
		reason  string
	}{
		{"HQ changed", ErrSendUnauthorized, prepared(sampleNewEmail()), ErrSendUnauthorized, ReasonUnauthorized},
		{"the caller's check failed", nil, func(context.Context) (Account, NewEmail, error) {
			return Account{}, NewEmail{}, changed
		}, changed, ReasonChanged},
		{"another account", nil, func(context.Context) (Account, NewEmail, error) {
			return Account{ID: "acct-2"}, sampleNewEmail(), nil
		}, ErrSendUnauthorized, ReasonUnauthorized},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			b, sender, authz, _ := newEmailFixture()
			authz.set(tc.authz)
			record, err := b.SendNew(context.Background(), "u1", "hq-1", "r", "acct-1", tc.prepare)
			if !errors.Is(err, tc.want) || record.State != DeliveryNotSent || record.Reason != tc.reason {
				t.Fatalf("SendNew = %+v, %v; want not sent (%s), %v", record, err, tc.reason, tc.want)
			}
			if sender.newCount() != 0 {
				t.Fatal("a message was sent")
			}
			// The review is spent: the person reviews again.
			if _, err := b.SendNew(context.Background(), "u1", "hq-1", "r", "acct-1", prepared(sampleNewEmail())); !errors.Is(err, ErrNewEmailUsed) {
				t.Fatalf("a refused review could be used again: %v", err)
			}
		})
	}
}

func TestBrokerSendNewSortsResults(t *testing.T) {
	cases := []struct {
		err    error
		state  Delivery
		reason string
	}{
		{notSent(ErrPermissionDenied), DeliveryNotSent, ReasonPermission},
		{notSent(ErrExpired), DeliveryNotSent, ReasonExpired},
		{notSent(ErrUnreachable), DeliveryNotSent, ReasonUnreachable},
		{notSent(ErrTimeout), DeliveryNotSent, ReasonTooSlow},
		{notSent(ErrLocalRequest), DeliveryNotSent, ReasonLocal},
		{notSent(ErrProvider), DeliveryNotSent, ReasonRefused},
		{ErrDeliveryUnknown, DeliveryUnknown, ""},
		// An error that proves nothing is not known, never "not sent".
		{errors.New("something else"), DeliveryUnknown, ""},
		{ErrPermissionDenied, DeliveryUnknown, ""},
	}
	for _, tc := range cases {
		b, sender, _, _ := newEmailFixture()
		sender.newErr = tc.err
		record, err := b.SendNew(context.Background(), "u1", "hq-1", "r", "acct-1", prepared(sampleNewEmail()))
		if record.State != tc.state || record.Reason != tc.reason || err == nil {
			t.Errorf("%v: got %+v, %v; want %s %q", tc.err, record, err, tc.state, tc.reason)
		}
	}
}

func TestBrokerSendNewLeavesRepliesAlone(t *testing.T) {
	b, sender, _, _ := newEmailFixture()
	p, err := b.CreateProposal(context.Background(), "u1", "hq-1", samplePayload())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := b.SendNew(context.Background(), "u1", "hq-1", p.ID, "acct-1", prepared(sampleNewEmail())); err != nil {
		t.Fatal(err)
	}
	if final, err := b.ConfirmSend(context.Background(), "u1", p.ID, p.Hash()); err != nil || final.Status != ProposalSent {
		t.Fatalf("reply after a new email with the same id = %+v, %v", final, err)
	}
	if sender.count() != 1 || sender.newCount() != 1 {
		t.Fatalf("replies %d, new %d", sender.count(), sender.newCount())
	}
}

func TestBrokerSendNewForgetsOldOutcomes(t *testing.T) {
	b, _, _, _ := newEmailFixture()
	now := time.Now()
	b.now = func() time.Time { return now }
	if _, err := b.SendNew(context.Background(), "u1", "hq-1", "old", "acct-1", prepared(sampleNewEmail())); err != nil {
		t.Fatal(err)
	}
	now = now.Add(NewEmailRetention + time.Minute)
	if _, err := b.SendNew(context.Background(), "u1", "hq-1", "new", "acct-1", prepared(sampleNewEmail())); err != nil {
		t.Fatal(err)
	}
	if _, ok := b.NewEmailOutcome("u1", "old"); ok {
		t.Fatal("an outcome older than a day was kept")
	}
}

func TestBrokerSendNewNeedsASenderOfNewEmails(t *testing.T) {
	b, _, _, _ := newBrokerFixture() // a reply-only sender
	if _, err := b.SendNew(context.Background(), "u1", "hq-1", "r", "acct-1", prepared(sampleNewEmail())); !errors.Is(err, ErrBrokerUnconfigured) {
		t.Fatalf("got %v", err)
	}
}
