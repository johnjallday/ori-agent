package server

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/connections"
	"github.com/johnjallday/ori-agent/internal/mailbox"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/vault"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// newSender sends replies and new emails and counts both.
type newSender struct {
	recordingSender
	news []mailbox.NewEmail
	err  error
}

func (s *newSender) SendNew(_ context.Context, _ mailbox.Account, e mailbox.NewEmail) (mailbox.SendResult, error) {
	s.news = append(s.news, e)
	return mailbox.SendResult{ProviderMessageID: "new-1"}, s.err
}

type fixedGrants struct {
	conn *connections.Connection
	err  error
}

func (g fixedGrants) Load() (*connections.Connection, error) { return g.conn, g.err }

func gmailGrant(ref string, scopes ...string) fixedGrants {
	return fixedGrants{conn: &connections.Connection{Grants: map[connections.ProductKey]*connections.ProductGrant{
		connections.ProductGmail: {Product: connections.ProductGmail, CredentialRef: ref, GrantedScopes: scopes, Health: connections.HealthHealthy},
	}}}
}

type downloadEmailCase struct {
	mail     *downloadEmail
	sender   *newSender
	replies  *replyService
	hq       *personalhq.Service
	userID   string
	accounts *fakeAccounts
}

func newDownloadEmailCase(t *testing.T) *downloadEmailCase {
	t.Helper()
	ctx := context.Background()
	db := newFixtureDatabase(t)
	profiles := userprofile.NewSQLiteStore(db)
	sessionStore := session.NewSQLiteStore(db)
	hq := personalhq.NewService(profiles, sessionStore)
	userID := userprofile.LocalUserID
	_ = profiles.Upsert(ctx, &userprofile.UserProfile{ID: userID})
	_ = sessionStore.CreateWorkspace(ctx, &session.Workspace{ID: "hq-1", Name: "HQ", Kind: session.WorkspaceKindWorkspace, OwnerUserID: userID, Status: session.WorkspaceStatusActive})
	if _, err := hq.Designate(ctx, userID, "hq-1"); err != nil {
		t.Fatalf("designate: %v", err)
	}
	wstore := workspace.NewInMemoryStore()
	_ = wstore.Save(&workspace.Workspace{ID: "hq-1", FolderSlug: "home base", MCPBindings: []workspace.MCPBinding{{
		ID: "b1", ServerName: "gmail", Enabled: true,
		Config: map[string]any{"account_id": "acct-1", "allowed_actions": []any{"read", "search"}},
	}}})
	// Downloads has no mail binding and never gets one.
	_ = wstore.Save(&workspace.Workspace{ID: "downloads-1"})
	accounts := &fakeAccounts{acc: &vault.EmailAccount{ID: "acct-1", Provider: vault.EmailProviderGmail,
		AuthType: vault.EmailAuthTypeOAuth2, EmailAddress: "jamie@example.com", DisplayName: "Jamie Lee"}}
	sender := &newSender{}
	broker := mailbox.NewBroker(sender, &sendAuthorizer{hq: hq, workspaces: wstore}, logAuditSink{})
	c := &downloadEmailCase{sender: sender, hq: hq, userID: userID, accounts: accounts,
		replies: newReplyService(hq, wstore, accounts, fakeReader{}, broker)}
	c.mail = &downloadEmail{hq: hq, workspaces: wstore, accounts: accountsOf{c}, broker: broker,
		google: gmailGrant("acct-1", connections.GmailReadonlyScope, connections.GmailSendScope),
		user:   func(context.Context) (string, error) { return userID, nil }}
	return c
}

// accountsOf reads the case's account as it is at each call.
type accountsOf struct{ c *downloadEmailCase }

func (a accountsOf) GetEmailAccount(ctx context.Context, id string) (*vault.EmailAccount, error) {
	return a.c.accounts.GetEmailAccount(ctx, id)
}

func outgoing() workspace.OutgoingEmail {
	return workspace.OutgoingEmail{FromName: "Jamie Lee", FromAddress: "jamie@example.com",
		To: "sarah@example.com", Subject: "Invoice 1042", Body: "Could you approve it?"}
}

func TestDownloadEmailFromNamesHQsAccount(t *testing.T) {
	c := newDownloadEmailCase(t)
	from, err := c.mail.From(context.Background())
	if err != nil || from != (workspace.EmailFrom{AccountID: "acct-1", Name: "Jamie Lee", Address: "jamie@example.com"}) {
		t.Fatalf("From = %+v, %v", from, err)
	}
}

func TestDownloadEmailFromSaysWhyItCannotSend(t *testing.T) {
	for name, tc := range map[string]struct {
		change func(*downloadEmailCase)
		reason string
	}{
		"a locked vault":    {func(c *downloadEmailCase) { c.accounts.acc, c.accounts.err = nil, vault.ErrVaultLocked }, "vault_locked"},
		"a missing account": {func(c *downloadEmailCase) { c.accounts.acc, c.accounts.err = nil, errors.New("gone") }, "no_mailbox"},
		"an app password": {func(c *downloadEmailCase) {
			c.accounts.acc.AuthType = vault.EmailAuthTypeAppPassword
		}, "cannot_send"},
		"another provider": {func(c *downloadEmailCase) { c.accounts.acc.Provider = vault.EmailProviderIMAPSMTP }, "cannot_send"},
		"reading only": {func(c *downloadEmailCase) {
			c.mail.google = gmailGrant("acct-1", connections.GmailReadonlyScope)
		}, "read_only"},
		"revoked, as Ori knows it": {func(c *downloadEmailCase) {
			g := gmailGrant("acct-1", connections.GmailReadonlyScope, connections.GmailSendScope)
			g.conn.Grants[connections.ProductGmail].Health = connections.HealthReconnectRequired
			c.mail.google = g
		}, "reconnect"},
		"no HQ": {func(c *downloadEmailCase) {
			if _, err := c.hq.Clear(context.Background(), c.userID); err != nil {
				panic(err)
			}
		}, "no_hq"},
		"no mailbox": {func(c *downloadEmailCase) {
			c.mail.workspaces = workspace.NewInMemoryStore()
			_ = c.mail.workspaces.Save(&workspace.Workspace{ID: "hq-1", FolderSlug: "home base"})
		}, "no_mailbox"},
	} {
		t.Run(name, func(t *testing.T) {
			c := newDownloadEmailCase(t)
			tc.change(c)
			_, err := c.mail.From(context.Background())
			var unavailable *workspace.EmailUnavailable
			if !errors.As(err, &unavailable) || unavailable.Reason != tc.reason || unavailable.Message == "" {
				t.Fatalf("From error = %v; want %s", err, tc.reason)
			}
			// One sentence, and the existing place that fixes it.
			if strings.Count(unavailable.Message, ". ") != 0 || unavailable.Fix == "" || !strings.HasPrefix(unavailable.Href, "/") {
				t.Fatalf("%s: %+v", tc.reason, unavailable)
			}
			if tc.reason == "no_mailbox" && unavailable.Href != "/workspaces/home%20base?station=email" {
				t.Fatalf("mailbox setup at %q", unavailable.Href)
			}
		})
	}
}

// An account connected before the Google connection recorded permissions has
// no record: Gmail decides at Send, and its refusal reads as not sent.
func TestDownloadEmailAnAccountWithoutARecordIsTried(t *testing.T) {
	c := newDownloadEmailCase(t)
	c.mail.google = gmailGrant("another-account", connections.GmailReadonlyScope)
	if _, err := c.mail.From(context.Background()); err != nil {
		t.Fatalf("From = %v", err)
	}
	c.mail.google = fixedGrants{}
	if _, err := c.mail.From(context.Background()); err != nil {
		t.Fatalf("without a connection From = %v", err)
	}
}

func TestDownloadEmailChecksTheDraft(t *testing.T) {
	c := newDownloadEmailCase(t)
	got, err := c.mail.Check(workspace.OutgoingEmail{To: "Sarah <sarah@example.com>", Subject: " Invoice\n 1042 ", Body: "Hi\r\nthere"})
	if err != nil || got.To != "sarah@example.com" || got.Subject != "Invoice 1042" || got.Body != "Hi\nthere" {
		t.Fatalf("Check = %+v, %v", got, err)
	}
	for field, e := range map[string]workspace.OutgoingEmail{
		"to":      {To: "Sarah", Subject: "s", Body: "b"},
		"subject": {To: "a@b.com", Subject: " ", Body: "b"},
		"message": {To: "a@b.com", Subject: "s", Body: "\n"},
	} {
		var bad *workspace.EmailFieldError
		if _, err := c.mail.Check(e); !errors.As(err, &bad) || bad.Field != field {
			t.Errorf("%s: %v", field, err)
		}
	}
}

func TestDownloadEmailSendsOnceThroughHQAndNeverAsAReply(t *testing.T) {
	c := newDownloadEmailCase(t)
	ctx := context.Background()
	prepare := func(context.Context) (workspace.OutgoingEmail, error) { return outgoing(), nil }
	outcome, err := c.mail.Send(ctx, "review-1", "acct-1", prepare)
	if err != nil || outcome.State != "sent" || len(c.sender.news) != 1 || c.sender.calls != 0 {
		t.Fatalf("Send = %+v, %v; news %d replies %d", outcome, err, len(c.sender.news), c.sender.calls)
	}
	if got := c.sender.news[0]; got.To != "sarah@example.com" || got.FromName != "Jamie Lee" || got.Attachment != nil {
		t.Fatalf("sent %+v", got)
	}
	if _, err := c.mail.Send(ctx, "review-1", "acct-1", prepare); !errors.Is(err, workspace.ErrEmailUsed) || len(c.sender.news) != 1 {
		t.Fatalf("again: %v", err)
	}
	// HQ's reply cards list everything the broker holds as a proposal: a new
	// email is not among them, and their Send cannot reach it.
	if list := c.replies.ListProposals(c.userID); len(list) != 0 {
		t.Fatalf("a new email among the replies: %+v", list)
	}
	if _, err := c.replies.ConfirmSend(ctx, c.userID, "review-1", ""); !errors.Is(err, mailbox.ErrProposalNotFound) {
		t.Fatalf("reply Send of a new email: %v", err)
	}
	if o, ok := c.mail.Outcome(ctx, "review-1"); !ok || o.State != "sent" {
		t.Fatalf("Outcome = %+v, %v", o, ok)
	}
	// Replies work as before.
	p, err := c.replies.DraftReply(ctx, c.userID, "t1", "Looks good.")
	if err != nil {
		t.Fatal(err)
	}
	if final, err := c.replies.ConfirmSend(ctx, c.userID, p.ID, p.Hash()); err != nil || final.Status != mailbox.ProposalSent || c.sender.calls != 1 {
		t.Fatalf("reply = %+v, %v", final, err)
	}
}

func TestDownloadEmailSendsOnlyFromHQsAccount(t *testing.T) {
	c := newDownloadEmailCase(t)
	prepare := func(context.Context) (workspace.OutgoingEmail, error) { return outgoing(), nil }
	// An account HQ's binding does not name, even one Downloads could reach.
	if _, err := c.mail.Send(context.Background(), "r1", "acct-2", prepare); !errors.Is(err, workspace.ErrEmailNotAuthorized) {
		t.Fatalf("another account: %v", err)
	}
	if _, err := c.hq.Clear(context.Background(), c.userID); err != nil {
		t.Fatal(err)
	}
	if _, err := c.mail.Send(context.Background(), "r2", "acct-1", prepare); !errors.Is(err, workspace.ErrEmailNotAuthorized) {
		t.Fatalf("no HQ: %v", err)
	}
	if len(c.sender.news) != 0 {
		t.Fatal("sent outside HQ")
	}
}

func TestDownloadEmailAttachesTheFileAsGiven(t *testing.T) {
	if workspace.DownloadEmailFileBytes != mailbox.MaxAttachmentBytes {
		t.Fatalf("Downloads allows %d bytes, Gmail %d", workspace.DownloadEmailFileBytes, mailbox.MaxAttachmentBytes)
	}
	c := newDownloadEmailCase(t)
	data := []byte("%PDF bytes")
	_, err := c.mail.Send(context.Background(), "r", "acct-1", func(context.Context) (workspace.OutgoingEmail, error) {
		e := outgoing()
		e.File = &workspace.OutgoingFile{Name: "송장.pdf", Data: data}
		return e, nil
	})
	if err != nil || len(c.sender.news) != 1 {
		t.Fatalf("Send: %v", err)
	}
	if a := c.sender.news[0].Attachment; a == nil || a.Name != "송장.pdf" || string(a.Data) != string(data) {
		t.Fatalf("attachment %+v", a)
	}
}

func TestDownloadEmailReportsWhatGmailDid(t *testing.T) {
	for state, err := range map[string]error{
		"not_sent": &mailbox.NotSentError{Reason: mailbox.ErrPermissionDenied},
		"unknown":  mailbox.ErrDeliveryUnknown,
	} {
		c := newDownloadEmailCase(t)
		c.sender.err = err
		outcome, got := c.mail.Send(context.Background(), "r", "acct-1", func(context.Context) (workspace.OutgoingEmail, error) { return outgoing(), nil })
		if outcome.State != state || got == nil || outcome.ID != "r" {
			t.Fatalf("%s: %+v, %v", state, outcome, got)
		}
	}
}
