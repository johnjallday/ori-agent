package workspace

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeHQMail stands for Personal HQ's account behind the mail broker.
type fakeHQMail struct {
	mu          sync.Mutex
	from        EmailFrom
	unavailable *EmailUnavailable
	sent        []OutgoingEmail
	outcomes    map[string]EmailOutcome
	result      EmailOutcome // what a send that reaches Gmail becomes
	resultErr   error
	// What the send's context was when it started.
	sendErr      error
	sendDeadline time.Time
	duringSend   func() // runs inside Send before prepare
}

func (m *fakeHQMail) From(context.Context) (EmailFrom, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.unavailable != nil {
		return EmailFrom{}, m.unavailable
	}
	return m.from, nil
}

func (m *fakeHQMail) Check(e OutgoingEmail) (OutgoingEmail, error) {
	if !strings.Contains(e.To, "@") {
		return OutgoingEmail{}, &EmailFieldError{Field: "to", Message: "Type one email address in To."}
	}
	e.To = strings.TrimSpace(e.To)
	e.Subject = strings.Join(strings.Fields(e.Subject), " ")
	e.Body = strings.ReplaceAll(e.Body, "\r\n", "\n")
	if e.Subject == "" {
		return OutgoingEmail{}, &EmailFieldError{Field: "subject", Message: "Add a subject."}
	}
	return e, nil
}

func (m *fakeHQMail) Send(ctx context.Context, id, accountID string, prepare func(context.Context) (OutgoingEmail, error)) (EmailOutcome, error) {
	m.mu.Lock()
	if m.outcomes == nil {
		m.outcomes = map[string]EmailOutcome{}
	}
	if o, used := m.outcomes[id]; used {
		m.mu.Unlock()
		return o, ErrEmailUsed
	}
	m.outcomes[id] = EmailOutcome{ID: id, State: "sending"}
	m.sendErr = ctx.Err()
	m.sendDeadline, _ = ctx.Deadline()
	during := m.duringSend
	m.mu.Unlock()
	if during != nil {
		during()
	}
	// As the broker does: HQ's account first, then the caller's checks.
	m.mu.Lock()
	if accountID != m.from.AccountID || m.unavailable != nil {
		m.outcomes[id] = EmailOutcome{ID: id, State: "not_sent", Reason: "unauthorized"}
		m.mu.Unlock()
		return m.outcomes[id], ErrEmailNotAuthorized
	}
	m.mu.Unlock()
	out, err := prepare(ctx)
	m.mu.Lock()
	defer m.mu.Unlock()
	if err != nil {
		m.outcomes[id] = EmailOutcome{ID: id, State: "not_sent", Reason: "changed"}
		return m.outcomes[id], err
	}
	m.sent = append(m.sent, out)
	o := m.result
	if o.State == "" {
		o.State = "sent"
	}
	o.ID = id
	m.outcomes[id] = o
	return o, m.resultErr
}

func (m *fakeHQMail) Outcome(_ context.Context, id string) (EmailOutcome, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	o, ok := m.outcomes[id]
	return o, ok
}

func (m *fakeHQMail) count() int { m.mu.Lock(); defer m.mu.Unlock(); return len(m.sent) }

type downloadEmailFixture struct {
	*inboxChatFixture
	mail *fakeHQMail
}

func newDownloadEmail(t *testing.T) *downloadEmailFixture {
	t.Helper()
	f := &downloadEmailFixture{inboxChatFixture: newInboxChat(t), mail: &fakeHQMail{
		from: EmailFrom{AccountID: "acct-1", Name: "Jamie Lee", Address: "jamie@example.com"},
	}}
	f.h.SetDownloadEmail(f.mail)
	return f
}

func (f *downloadEmailFixture) draft() downloadEmailBody {
	return downloadEmailBody{
		Item: f.items["A.txt"], To: " sarah@example.com ",
		Subject: "Approval  requested for invoice 1042", Message: "Hi Sarah,\r\n\r\nCould you approve it?",
	}
}

// call posts to one of the email endpoints and returns the status and the body.
func (f *downloadEmailFixture) call(t *testing.T, handler http.HandlerFunc, body any) (int, map[string]any) {
	t.Helper()
	out, _ := proposalCall(t, f.linkedOpenFixture, handler, "", body)
	if out.Header().Get("Cache-Control") != "no-store" || strings.Contains(out.Body.String(), "PRIVATE") {
		t.Fatalf("response leaked or was cached: %s", out.Body)
	}
	var got map[string]any
	if err := json.Unmarshal(out.Body.Bytes(), &got); err != nil {
		t.Fatalf("%d %s", out.Code, out.Body)
	}
	return out.Code, got
}

func (f *downloadEmailFixture) review(t *testing.T, draft downloadEmailBody) (downloadEmailReview, downloadEmailBody) {
	t.Helper()
	out, _ := proposalCall(t, f.linkedOpenFixture, f.h.DownloadEmailReview, "", draft)
	var review downloadEmailReview
	decodeAnswer(t, out, &review)
	// The page sends back the email as the review showed it.
	confirmed := downloadEmailBody{Item: draft.Item, To: review.To, Subject: review.Subject, Message: review.Message, Attach: draft.Attach, Review: &review.Review}
	return review, confirmed
}

func whatChanged(got map[string]any) string {
	details, _ := got["details"].(map[string]any)
	what, _ := details["what"].(string)
	return what
}

func TestDownloadEmailReviewsThenSendsOnce(t *testing.T) {
	f := newDownloadEmail(t)
	code, sender := f.call(t, f.h.DownloadEmailSender, struct{}{})
	if from, _ := sender["from"].(map[string]any); code != 200 || from["address"] != "jamie@example.com" || from["name"] != "Jamie Lee" {
		t.Fatalf("sender = %d %v", code, sender)
	}
	review, confirmed := f.review(t, f.draft())
	if f.mail.count() != 0 {
		t.Fatal("a review sent something")
	}
	if review.To != "sarah@example.com" || review.Subject != "Approval requested for invoice 1042" ||
		review.Message != "Hi Sarah,\n\nCould you approve it?" || review.From.Address != "jamie@example.com" ||
		review.Review.Lead != "Avery" || review.File.Name != "A.txt" || review.Review.Token == "" {
		t.Fatalf("review = %+v", review)
	}
	if review.Expires > time.Now().Add(linkedSelectionTTL).Unix() {
		t.Fatal("a review outlives its listing")
	}
	code, result := f.call(t, f.h.DownloadEmailSend, confirmed)
	if code != 200 || result["state"] != "sent" || f.mail.count() != 1 {
		t.Fatalf("send = %d %v, %d sent", code, result, f.mail.count())
	}
	if got := f.mail.sent[0]; got != (OutgoingEmail{FromName: "Jamie Lee", FromAddress: "jamie@example.com",
		To: "sarah@example.com", Subject: review.Subject, Body: review.Message}) {
		t.Fatalf("sent %+v", got)
	}
	// A second press, a replay or a second tab: the same review again.
	code, again := f.call(t, f.h.DownloadEmailSend, confirmed)
	if details, _ := again["details"].(map[string]any); code != 409 || again["code"] != "email_used" || details["state"] != "sent" || f.mail.count() != 1 {
		t.Fatalf("second send = %d %v, %d sent", code, again, f.mail.count())
	}
	code, outcome := f.call(t, f.h.DownloadEmailOutcome, map[string]string{"id": review.Review.ID})
	if code != 200 || outcome["state"] != "sent" {
		t.Fatalf("outcome = %d %v", code, outcome)
	}
}

func TestDownloadEmailSendNeedsTheExactReview(t *testing.T) {
	f := newDownloadEmail(t)
	review, confirmed := f.review(t, f.draft())
	other := f.items["B.md"]
	for name, change := range map[string]func(*downloadEmailBody){
		"another recipient":     func(b *downloadEmailBody) { b.To = "everyone@example.com" },
		"another subject":       func(b *downloadEmailBody) { b.Subject += "!" },
		"another message":       func(b *downloadEmailBody) { b.Message += "\nP.S." },
		"the attachment on":     func(b *downloadEmailBody) { b.Attach = true },
		"another file":          func(b *downloadEmailBody) { b.Item = other },
		"another agent claimed": func(b *downloadEmailBody) { b.Review.Lead = "Casey" },
		"another account":       func(b *downloadEmailBody) { b.Review.AccountID = "acct-2" },
		"another sender":        func(b *downloadEmailBody) { b.Review.FromAddress = "boss@example.com" },
		"another id":            func(b *downloadEmailBody) { b.Review.ID = "00000000-0000-0000-0000-000000000000" },
		"a move permission":     func(b *downloadEmailBody) { b.Review.Token = b.Item.Selection },
		"a longer life":         func(b *downloadEmailBody) { b.Review.Token = "9" + b.Review.Token },
	} {
		t.Run(name, func(t *testing.T) {
			changed := confirmed
			seal := *confirmed.Review
			changed.Review = &seal
			change(&changed)
			code, got := f.call(t, f.h.DownloadEmailSend, changed)
			if code != 409 || got["code"] != "email_changed" || !strings.Contains(got["message"].(string), "Nothing was sent.") {
				t.Fatalf("got %d %v", code, got)
			}
		})
	}
	for name, body := range map[string]downloadEmailBody{
		"no review":       {Item: confirmed.Item, To: review.To, Subject: review.Subject, Message: review.Message},
		"an empty review": {Item: confirmed.Item, To: review.To, Subject: review.Subject, Message: review.Message, Review: &downloadEmailSeal{}},
	} {
		t.Run(name, func(t *testing.T) {
			if code, got := f.call(t, f.h.DownloadEmailSend, body); code != 400 {
				t.Fatalf("got %d %v", code, got)
			}
		})
	}
	if f.mail.count() != 0 {
		t.Fatal("sent without the exact review")
	}
	// None of those spent the review.
	if code, got := f.call(t, f.h.DownloadEmailSend, confirmed); code != 200 || got["state"] != "sent" {
		t.Fatalf("the review itself = %d %v", code, got)
	}
}

func TestDownloadEmailChecksAgainRightBeforeSending(t *testing.T) {
	for name, tc := range map[string]struct {
		what   string
		change func(*testing.T, *downloadEmailFixture)
	}{
		"a replaced file": {"file", func(t *testing.T, f *downloadEmailFixture) {
			p := filepath.Join(f.root, "A.txt")
			if err := os.Rename(p, p+".old"); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(p, []byte("PRIVATE replacement"), 0600); err != nil {
				t.Fatal(err)
			}
		}},
		"an edited file": {"file", func(t *testing.T, f *downloadEmailFixture) {
			if err := os.WriteFile(filepath.Join(f.root, "A.txt"), []byte("PRIVATE edited"), 0600); err != nil {
				t.Fatal(err)
			}
		}},
		"a file that left": {"file", func(t *testing.T, f *downloadEmailFixture) {
			if err := os.Remove(filepath.Join(f.root, "A.txt")); err != nil {
				t.Fatal(err)
			}
		}},
		"Downloads access lost": {"file", func(_ *testing.T, f *downloadEmailFixture) {
			f.h.SetOwnDownloads(func(string) bool { return false })
		}},
		"another agent": {"agent", func(t *testing.T, f *downloadEmailFixture) {
			if err := f.store.Update(f.id, func(ws *Workspace) error {
				if err := ws.AddAgent("Casey"); err != nil {
					return err
				}
				return ws.SetEntryAgentName("Casey")
			}); err != nil {
				t.Fatal(err)
			}
		}},
		"another account": {"account", func(_ *testing.T, f *downloadEmailFixture) {
			f.mail.mu.Lock()
			f.mail.from = EmailFrom{AccountID: "acct-2", Address: "other@example.com"}
			f.mail.mu.Unlock()
		}},
		"permission taken away": {"account", func(_ *testing.T, f *downloadEmailFixture) {
			f.mail.mu.Lock()
			f.mail.unavailable = &EmailUnavailable{Reason: "read_only", Message: "Gmail is connected for reading only."}
			f.mail.mu.Unlock()
		}},
	} {
		t.Run(name, func(t *testing.T) {
			f := newDownloadEmail(t)
			_, confirmed := f.review(t, f.draft())
			// The change lands after the review and Send were checked, right
			// before the message would leave.
			f.mail.duringSend = func() { tc.change(t, f) }
			code, got := f.call(t, f.h.DownloadEmailSend, confirmed)
			if code != 409 || got["code"] != "email_changed" || whatChanged(got) != tc.what || f.mail.count() != 0 {
				t.Fatalf("got %d %v, %d sent", code, got, f.mail.count())
			}
			// The review is spent: the person reviews again, with the draft kept.
			f.mail.duringSend = nil
			if code, got := f.call(t, f.h.DownloadEmailSend, confirmed); code != 409 || got["code"] != "email_used" {
				t.Fatalf("a refused review was used again: %d %v", code, got)
			}
		})
	}
}

// HQ's send policy refuses before the page's own checks run. The page still
// hears what changed.
func TestDownloadEmailNamesTheAccountChange(t *testing.T) {
	for name, tc := range map[string]struct {
		change func(*fakeHQMail)
		says   string
	}{
		"another account": {func(m *fakeHQMail) {
			m.from = EmailFrom{AccountID: "acct-2", Name: "Robin Park", Address: "robin@example.com"}
		}, "Personal HQ sends from another account now. Nothing was sent."},
		"reading only": {func(m *fakeHQMail) {
			m.unavailable = &EmailUnavailable{Reason: "read_only", Message: "Gmail is connected for reading only."}
		}, "Gmail is connected for reading only. Nothing was sent."},
	} {
		t.Run(name, func(t *testing.T) {
			f := newDownloadEmail(t)
			_, confirmed := f.review(t, f.draft())
			f.mail.duringSend = func() {
				f.mail.mu.Lock()
				tc.change(f.mail)
				f.mail.mu.Unlock()
			}
			code, got := f.call(t, f.h.DownloadEmailSend, confirmed)
			if code != 409 || whatChanged(got) != "account" || got["message"] != tc.says || f.mail.count() != 0 {
				t.Fatalf("got %d %v", code, got)
			}
		})
	}
}

func TestDownloadEmailSaysWhyAReviewNoLongerHolds(t *testing.T) {
	f := newDownloadEmail(t)
	ref, err := f.h.linkedFileSource(f.id, "project")
	if err != nil {
		t.Fatal(err)
	}
	_, confirmed := f.review(t, f.draft())

	expired := confirmed
	seal := *confirmed.Review
	past := time.Now().Add(-time.Minute).Unix()
	seal.Token = f.h.sealEmail(ref, expired, seal, past)
	expired.Review = &seal
	if code, got := f.call(t, f.h.DownloadEmailSend, expired); code != 409 || whatChanged(got) != "expired" {
		t.Fatalf("expired: %d %v", code, got)
	}

	restarted := confirmed
	old := *confirmed.Review
	old.Issued = processStarted.Add(-time.Hour).Unix()
	restarted.Review = &old
	if code, got := f.call(t, f.h.DownloadEmailSend, restarted); code != 409 || whatChanged(got) != "restart" ||
		!strings.Contains(got["message"].(string), "restarted") {
		t.Fatalf("restarted: %d %v", code, got)
	}
	if f.mail.count() != 0 {
		t.Fatal("sent a review that no longer holds")
	}
}

func TestDownloadEmailNeedsNoModel(t *testing.T) {
	f := newDownloadEmail(t)
	f.model = InboxModel{}
	f.h.SetInboxModel(nil)
	_, confirmed := f.review(t, f.draft())
	if code, got := f.call(t, f.h.DownloadEmailSend, confirmed); code != 200 || got["state"] != "sent" {
		t.Fatalf("got %d %v", code, got)
	}
}

func TestDownloadEmailRefusesBeforeReviewing(t *testing.T) {
	f := newDownloadEmail(t)
	bad := f.draft()
	bad.To = "Sarah"
	if code, got := f.call(t, f.h.DownloadEmailReview, bad); code != 400 || got["code"] != "email_field" {
		t.Fatalf("a name as To: %d %v", code, got)
	}
	f.mail.unavailable = &EmailUnavailable{Reason: "no_mailbox", Message: "Personal HQ has no mailbox connected."}
	if code, got := f.call(t, f.h.DownloadEmailReview, f.draft()); code != 409 || got["code"] != "email_unavailable" {
		t.Fatalf("no mailbox: %d %v", code, got)
	}
	if code, got := f.call(t, f.h.DownloadEmailSender, struct{}{}); code != 200 || got["unavailable"] == nil {
		t.Fatalf("sender without a mailbox: %d %v", code, got)
	}
	f.mail.unavailable = nil
	// Avery's record is gone: the Mailroom shows nobody.
	f.h.SetDownloadLead(func(string, string) *DownloadLead { return nil })
	if code, got := f.call(t, f.h.DownloadEmailReview, f.draft()); code != 409 || whatChanged(got) != "agent" {
		t.Fatalf("no agent: %d %v", code, got)
	}
	f.h.SetDownloadEmail(nil)
	if code, _ := f.call(t, f.h.DownloadEmailReview, f.draft()); code != 503 {
		t.Fatalf("without sending: %d", code)
	}
	if f.mail.count() != 0 {
		t.Fatal("sent something")
	}
}

func TestDownloadEmailNotSentAndNotKnownAreAnswers(t *testing.T) {
	for state, want := range map[string]string{"not_sent": "Nothing was sent.", "unknown": "Sent folder"} {
		f := newDownloadEmail(t)
		f.mail.result = EmailOutcome{State: state, Reason: "permission"}
		f.mail.resultErr = errors.New("from the broker")
		_, confirmed := f.review(t, f.draft())
		code, got := f.call(t, f.h.DownloadEmailSend, confirmed)
		if code != 200 || got["state"] != state || !strings.Contains(got["message"].(string), want) {
			t.Fatalf("%s: %d %v", state, code, got)
		}
		// A refusal for the account's sake leads to where it is fixed; a
		// result Ori cannot tell leads nowhere but Gmail's Sent folder.
		if fix := got["fix"]; (state == "not_sent") != (fix == "Enable sending" && got["href"] == "/settings#google-account") {
			t.Fatalf("%s: fix %v %v", state, fix, got["href"])
		}
	}
}

func TestDownloadEmailAttachesTheReviewedBytes(t *testing.T) {
	f := newDownloadEmail(t)
	name := "노스스타 송장 1042.pdf"
	body := []byte("%PDF-1.4 PRIVATE invoice bytes \x00\xff")
	if err := os.WriteFile(filepath.Join(f.root, name), body, 0600); err != nil {
		t.Fatal(err)
	}
	f.relist(t)
	draft := f.draft()
	draft.Item = f.items[name]

	plain, _ := f.review(t, draft)
	if plain.Attachment != nil || plain.Review.Digest != "" {
		t.Fatalf("attached without being asked: %+v", plain)
	}
	draft.Attach = true
	review, confirmed := f.review(t, draft)
	if review.Attachment == nil || review.Attachment.Name != name || review.Attachment.Bytes != int64(len(body)) || len(review.Review.Digest) != 64 {
		t.Fatalf("review = %+v", review)
	}
	if code, got := f.call(t, f.h.DownloadEmailSend, confirmed); code != 200 || got["state"] != "sent" {
		t.Fatalf("send = %d %v", code, got)
	}
	file := f.mail.sent[0].File
	if file == nil || file.Name != name || string(file.Data) != string(body) {
		t.Fatalf("sent %+v", file)
	}
	// The original stays in Downloads, unchanged.
	if kept, err := os.ReadFile(filepath.Join(f.root, name)); err != nil || string(kept) != string(body) {
		t.Fatalf("the original changed: %v", err)
	}
}

func TestDownloadEmailSendsNothingWhenTheBytesDiffer(t *testing.T) {
	f := newDownloadEmail(t)
	ref, err := f.h.linkedFileSource(f.id, "project")
	if err != nil {
		t.Fatal(err)
	}
	draft := f.draft()
	draft.Attach = true
	_, confirmed := f.review(t, draft)
	// Bytes that differ from the reviewed ones under the same version: only
	// the digest can tell.
	seal := *confirmed.Review
	seal.Digest = strings.Repeat("0", 64)
	expires, _ := linkedExpiry(seal.Token, time.Now())
	seal.Token = f.h.sealEmail(ref, confirmed, seal, expires)
	forged := confirmed
	forged.Review = &seal
	code, got := f.call(t, f.h.DownloadEmailSend, forged)
	if code != 409 || whatChanged(got) != "file" || !strings.Contains(got["message"].(string), "contents changed") || f.mail.count() != 0 {
		t.Fatalf("got %d %v", code, got)
	}
	// Turning the attachment off needs a new review too.
	off := confirmed
	off.Attach = false
	if code, got := f.call(t, f.h.DownloadEmailSend, off); code != 409 || whatChanged(got) != "review" {
		t.Fatalf("attachment off: %d %v", code, got)
	}
	if f.mail.count() != 0 {
		t.Fatal("sent")
	}
}

func TestDownloadEmailFileSizesShareOneUnit(t *testing.T) {
	if got := fileTooBig(26_000_000); got != "Gmail sends attachments up to 23.8 MiB. This file is 24.8 MiB." {
		t.Fatal(got)
	}
}

func TestDownloadEmailSaysBeforeTheReviewThatAFileIsTooBig(t *testing.T) {
	f := newDownloadEmail(t)
	big := filepath.Join(f.root, "Session.wav")
	if err := os.WriteFile(big, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(big, DownloadEmailFileBytes+1); err != nil {
		t.Fatal(err)
	}
	f.relist(t)
	draft := f.draft()
	draft.Item, draft.Attach = f.items["Session.wav"], true
	code, got := f.call(t, f.h.DownloadEmailReview, draft)
	details, _ := got["details"].(map[string]any)
	if code != 400 || details["field"] != "attach" || got["message"] != "Gmail sends attachments up to 23.8 MiB, and this file is just over that." {
		t.Fatalf("got %d %v", code, got)
	}
	// Without the file, the same email can be reviewed.
	draft.Attach = false
	if code, _ := f.call(t, f.h.DownloadEmailReview, draft); code != 200 {
		t.Fatalf("without the file: %d", code)
	}
	if _, sender := f.call(t, f.h.DownloadEmailSender, struct{}{}); sender["max_file_bytes"] != float64(DownloadEmailFileBytes) {
		t.Fatalf("sender = %v", sender)
	}
}

// Closing or reloading the page cancels its request, not the send.
func TestDownloadEmailSendOutlivesThePage(t *testing.T) {
	f := newDownloadEmail(t)
	_, confirmed := f.review(t, f.draft())
	gone := func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithCancel(r.Context())
		cancel()
		f.h.DownloadEmailSend(w, r.WithContext(ctx))
	}
	if code, got := f.call(t, gone, confirmed); code != 200 || got["state"] != "sent" {
		t.Fatalf("got %d %v", code, got)
	}
	if f.mail.sendErr != nil {
		t.Fatal("the send ran on the page's cancelled request")
	}
	if left := time.Until(f.mail.sendDeadline); left <= 0 || left > 2*time.Minute {
		t.Fatalf("a send without a file has %v", left)
	}
}

// A file goes at the speed of the Mac's upload; the page is told how long a
// send may take, so it waits that long before it offers another try.
func TestDownloadEmailGivesAFileTimeToUpload(t *testing.T) {
	f := newDownloadEmail(t)
	plain, _ := f.review(t, f.draft())
	draft := f.draft()
	draft.Attach = true
	review, confirmed := f.review(t, draft)
	if plain.SendWithin != 120 || review.SendWithin != 600 {
		t.Fatalf("send within %d and %d seconds", plain.SendWithin, review.SendWithin)
	}
	if code, _ := f.call(t, f.h.DownloadEmailSend, confirmed); code != 200 {
		t.Fatalf("send %d", code)
	}
	if left := time.Until(f.mail.sendDeadline); left < 9*time.Minute || left > 10*time.Minute {
		t.Fatalf("a send with a file has %v", left)
	}
}

func TestDownloadEmailSaysWhyNothingWasSent(t *testing.T) {
	for reason, want := range map[string]string{
		"too_slow":    "The upload took too long and stopped before Gmail had all of it. Nothing was sent.",
		"local":       "Ori couldn’t prepare the email for Gmail. Nothing was sent.",
		"unreachable": "Ori couldn’t reach Gmail. Nothing was sent.",
	} {
		if got := emailOutcomeMessage(EmailOutcome{State: "not_sent", Reason: reason}); got != want {
			t.Errorf("%s: %q", reason, got)
		}
	}
}

func TestDownloadEmailOutcomeOfASendOriHasNoRecordOf(t *testing.T) {
	f := newDownloadEmail(t)
	for since, reason := range map[int64]string{
		0:                      "no record of sending this email",
		time.Now().UnixMilli(): "no record of sending this email",
		processStarted.Add(-time.Minute).UnixMilli(): "started again after you pressed Send",
	} {
		code, got := f.call(t, f.h.DownloadEmailOutcome, map[string]any{"id": "never-seen", "since": since})
		message, _ := got["message"].(string)
		if code != 200 || got["state"] != "unknown" || !strings.Contains(message, reason) || !strings.Contains(message, "Sent folder") {
			t.Fatalf("since %d: %d %v", since, code, got)
		}
	}
	// A day after a press in this run: the outcome was let go.
	started := processStarted
	processStarted = time.Now().Add(-48 * time.Hour)
	defer func() { processStarted = started }()
	if got := unrecordedReason(time.Now().Add(-25*time.Hour).UnixMilli(), time.Now()); got != "forgotten" {
		t.Fatalf("a day later: %s", got)
	}
}
