package server

import (
	"context"
	"errors"
	"net/url"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/connections"
	"github.com/johnjallday/ori-agent/internal/mailbox"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/vault"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// downloadEmail lets Downloads send one reviewed new email through Personal
// HQ's account. It sends only through the mail broker, under the same policy as
// HQ's replies: that HQ, and the account its email binding names. The Downloads
// workspace gets no mail binding and its agent no mail tools.
type downloadEmail struct {
	hq         *personalhq.Service
	workspaces workspace.Store
	accounts   emailAccountResolver
	google     googleGrants
	broker     *mailbox.Broker
	user       func(context.Context) (string, error)
}

// googleGrants is the Google connection, the only record of which permissions
// Google granted. *connections.Store satisfies it.
type googleGrants interface {
	Load() (*connections.Connection, error)
}

var _ workspace.DownloadEmail = (*downloadEmail)(nil)

const googleAccountSettings = "/settings#google-account"

// From answers from what Ori holds: HQ, its binding, the vault and the Google
// connection. It calls neither Google nor a model.
func (d *downloadEmail) From(ctx context.Context) (workspace.EmailFrom, error) {
	_, account, err := d.hqAccount(ctx)
	if err != nil {
		return workspace.EmailFrom{}, err
	}
	return workspace.EmailFrom{AccountID: account.ID, Name: strings.TrimSpace(account.DisplayName), Address: account.EmailAddress}, nil
}

// hqAccount is HQ's workspace id and the account it would send from, or why it
// cannot send.
func (d *downloadEmail) hqAccount(ctx context.Context) (string, *vault.EmailAccount, error) {
	unavailable := func(reason, message, fix, href string) error {
		return &workspace.EmailUnavailable{Reason: reason, Message: message, Fix: fix, Href: href}
	}
	userID, err := d.user(ctx)
	if err != nil {
		return "", nil, unavailable("unknown", "Ori can’t tell which account would send this.", "", "")
	}
	status, err := d.hq.Status(ctx, userID)
	if err != nil || status == nil || !status.Valid {
		return "", nil, unavailable("no_hq", "Email goes out through Personal HQ, and there is none yet.", "Set up Personal HQ", "/")
	}
	ws, err := d.workspaces.Get(status.WorkspaceID)
	if err != nil || ws == nil {
		return "", nil, unavailable("no_hq", "Email goes out through Personal HQ, and Ori can’t open it.", "Open Home", "/")
	}
	// HQ's own email setup, where a mailbox is connected and linked.
	hqEmail := "/"
	if slug := strings.TrimSpace(ws.FolderSlug); slug != "" {
		hqEmail = "/workspaces/" + url.PathEscape(slug) + "?station=email"
	}
	binding, ok := emailBindingFor(ws)
	if !ok {
		return "", nil, unavailable("no_mailbox", "Personal HQ has no mailbox connected.", "Set up HQ’s email", hqEmail)
	}
	account, err := d.accounts.GetEmailAccount(ctx, stringFromConfig(binding.Config, "account_id"))
	switch {
	case errors.Is(err, vault.ErrVaultLocked):
		return "", nil, unavailable("vault_locked", "The vault that keeps Personal HQ’s mailbox is locked.", "Unlock the vault", "/vaults")
	case err != nil || account == nil:
		return "", nil, unavailable("no_mailbox", "Personal HQ’s mailbox can’t be found.", "Set up HQ’s email", hqEmail)
	case account.Provider != vault.EmailProviderGmail || account.AuthType != vault.EmailAuthTypeOAuth2:
		return "", nil, unavailable("cannot_send", "Ori can read Personal HQ’s mailbox but sends only through Gmail connected with Google.", "Open Google Account", googleAccountSettings)
	}
	// Only the Google connection records what was granted. An account added
	// another way has no such record: Gmail decides at Send.
	if conn, err := d.google.Load(); err == nil {
		if grant, ok := conn.Grant(connections.ProductGmail); ok && grant != nil && grant.CredentialRef == account.ID {
			switch {
			case grant.Health == connections.HealthReconnectRequired:
				return "", nil, unavailable("reconnect", "Gmail needs you to connect it again.", "Reconnect Gmail", googleAccountSettings)
			case !slices.Contains(grant.GrantedScopes, connections.GmailSendScope):
				return "", nil, unavailable("read_only", "Gmail is connected for reading only.", "Enable sending", googleAccountSettings)
			}
		}
	}
	return status.WorkspaceID, account, nil
}

// Check returns the email as it would go out, or the field that stops it.
func (d *downloadEmail) Check(email workspace.OutgoingEmail) (workspace.OutgoingEmail, error) {
	field := func(name, message string) error { return &workspace.EmailFieldError{Field: name, Message: message} }
	to, err := mailbox.RecipientAddress(email.To)
	if err != nil {
		return workspace.OutgoingEmail{}, field("to", "Type one email address in To, such as name@example.com.")
	}
	subject := mailbox.HeaderLine(email.Subject)
	body := strings.ReplaceAll(strings.ReplaceAll(email.Body, "\r\n", "\n"), "\r", "\n")
	switch {
	case subject == "":
		return workspace.OutgoingEmail{}, field("subject", "Add a subject.")
	case len(subject) > mailbox.MaxNewEmailSubjectBytes:
		return workspace.OutgoingEmail{}, field("subject", "Use a shorter subject.")
	case strings.TrimSpace(body) == "":
		return workspace.OutgoingEmail{}, field("message", "Write a message.")
	case len(body) > mailbox.MaxNewEmailBodyBytes:
		return workspace.OutgoingEmail{}, field("message", "Use a shorter message.")
	}
	email.To, email.Subject, email.Body = to, subject, body
	return email, nil
}

// Send sends once, by the broker. A change found right before sending comes
// back as prepare returned it, and nothing is sent.
func (d *downloadEmail) Send(ctx context.Context, id, accountID string, prepare func(context.Context) (workspace.OutgoingEmail, error)) (workspace.EmailOutcome, error) {
	userID, err := d.user(ctx)
	if err != nil {
		return workspace.EmailOutcome{}, err
	}
	hqID := ""
	if status, err := d.hq.Status(ctx, userID); err == nil && status != nil && status.Valid {
		hqID = status.WorkspaceID
	}
	record, err := d.broker.SendNew(ctx, userID, hqID, id, accountID, func(ctx context.Context) (mailbox.Account, mailbox.NewEmail, error) {
		out, err := prepare(ctx)
		if err != nil {
			return mailbox.Account{}, mailbox.NewEmail{}, err
		}
		email := mailbox.NewEmail{FromName: out.FromName, FromAddress: out.FromAddress, To: out.To, Subject: out.Subject, Body: out.Body}
		if out.File != nil {
			email.Attachment = &mailbox.Attachment{Name: out.File.Name, ContentType: out.File.ContentType, Data: out.File.Data}
		}
		return mailbox.Account{ID: accountID, Provider: string(vault.EmailProviderGmail), EmailAddress: out.FromAddress}, email, nil
	})
	outcome := emailOutcome(record)
	switch {
	case errors.Is(err, mailbox.ErrNewEmailUsed):
		return outcome, workspace.ErrEmailUsed
	case errors.Is(err, mailbox.ErrSendUnauthorized):
		return outcome, workspace.ErrEmailNotAuthorized
	case errors.Is(err, mailbox.ErrBrokerUnconfigured):
		return workspace.EmailOutcome{}, err
	}
	return outcome, err
}

func (d *downloadEmail) Outcome(ctx context.Context, id string) (workspace.EmailOutcome, bool) {
	userID, err := d.user(ctx)
	if err != nil {
		return workspace.EmailOutcome{}, false
	}
	record, ok := d.broker.NewEmailOutcome(userID, id)
	return emailOutcome(record), ok
}

func emailOutcome(r mailbox.NewEmailRecord) workspace.EmailOutcome {
	at := r.FinishedAt
	if at.IsZero() {
		at = r.StartedAt
	}
	return workspace.EmailOutcome{ID: r.ID, State: string(r.State), Reason: r.Reason, At: at}
}
