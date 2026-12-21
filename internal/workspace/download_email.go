package workspace

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/google/uuid"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

// One new email about one download, sent through Personal HQ's account. The
// page drafts it; a review shows it as it will go out and seals what it stands
// on; one press on Send sends exactly that, once. Nothing here is stored or
// logged: the review travels with the page, and the server keeps only what
// became of each send (DownloadEmail.Outcome).

// DownloadEmail is Personal HQ's mail account as Downloads may use it. The
// server implements it over the mail broker, which alone sends.
type DownloadEmail interface {
	// From names the account HQ sends from, or says with *EmailUnavailable
	// why it cannot. It calls neither Google nor a model.
	From(ctx context.Context) (EmailFrom, error)
	// Check returns the email as it would go out, with the recipient as one
	// bare address, or an *EmailFieldError.
	Check(email OutgoingEmail) (OutgoingEmail, error)
	// Send sends once under the review id. prepare runs right before the
	// message leaves this Mac and returns it as it goes; its error means not
	// sent and comes back as it is. ErrEmailUsed means the id was used before.
	Send(ctx context.Context, id, accountID string, prepare func(context.Context) (OutgoingEmail, error)) (EmailOutcome, error)
	// Outcome says what became of an earlier send, for as long as Ori runs.
	Outcome(ctx context.Context, id string) (EmailOutcome, bool)
}

// EmailFrom is who an email goes out from.
type EmailFrom struct {
	AccountID string `json:"account_id"`
	Name      string `json:"name,omitempty"`
	Address   string `json:"address"`
}

// EmailUnavailable says in one sentence why Ori cannot send now, and names the
// existing place that fixes it.
type EmailUnavailable struct {
	Reason  string `json:"reason"`
	Message string `json:"message"`
	Fix     string `json:"fix,omitempty"`
	Href    string `json:"href,omitempty"`
}

func (e *EmailUnavailable) Error() string { return e.Message }

// EmailFieldError is a field of the draft that cannot go out as it is.
type EmailFieldError struct {
	Field   string `json:"field"`
	Message string `json:"message"`
}

func (e *EmailFieldError) Error() string { return e.Message }

// OutgoingEmail is one new email as it goes out.
type OutgoingEmail struct {
	FromName, FromAddress string
	To, Subject, Body     string
	File                  *OutgoingFile
}

// OutgoingFile is the original file, with the bytes it had when it was read.
type OutgoingFile struct {
	Name, ContentType string
	Data              []byte
}

// EmailOutcome is what became of a send: sending, sent, not_sent or unknown.
type EmailOutcome struct {
	ID     string    `json:"id"`
	State  string    `json:"state"`
	Reason string    `json:"reason,omitempty"`
	At     time.Time `json:"at"`
}

// Errors a DownloadEmail returns from Send.
var (
	ErrEmailUsed          = errors.New("this email review was already used")
	ErrEmailNotAuthorized = errors.New("personal hq cannot send from the reviewed account")
)

// SetDownloadEmail wires sending; without it Downloads only drafts.
func (h *HTTPHandler) SetDownloadEmail(d DownloadEmail) { h.downloadEmail = d }

// processStarted tells a review sealed before a restart from a forged one.
var processStarted = time.Now()

// sendWithin bounds one send, which goes on when the page is closed. A file
// goes at the speed of this Mac's upload: Gmail's largest, about 34 MB once
// encoded, takes three minutes at 1.5 Mbit/s.
func sendWithin(attach bool) time.Duration {
	if attach {
		return 10 * time.Minute
	}
	return 2 * time.Minute
}

// DownloadEmailFileBytes is the largest original Gmail takes as an attachment
// (mailbox.MaxAttachmentBytes).
const DownloadEmailFileBytes = 25_000_000

type downloadEmailBody struct {
	Item    linkedMoveBodyItem `json:"item"`
	To      string             `json:"to"`
	Subject string             `json:"subject"`
	Message string             `json:"message"`
	Attach  bool               `json:"attach,omitempty"`
	// A send carries the review it confirms, as the review returned it.
	Review *downloadEmailSeal `json:"review,omitempty"`
}

// downloadEmailSeal is what a review stood on. Its token proves it, so the page
// can carry it and the server keeps nothing between review and Send.
type downloadEmailSeal struct {
	ID          string `json:"id"`
	Token       string `json:"token"`
	Issued      int64  `json:"issued"`
	Lead        string `json:"lead"`
	AccountID   string `json:"account_id"`
	FromName    string `json:"from_name"`
	FromAddress string `json:"from_address"`
	// Digest is the SHA-256 of the original's bytes when it is attached, so
	// the review holds the bytes and not only the name, size and date.
	Digest string `json:"digest,omitempty"`
}

type downloadEmailReview struct {
	Review     downloadEmailSeal  `json:"review"`
	Expires    int64              `json:"expires"`
	From       EmailFrom          `json:"from"`
	To         string             `json:"to"`
	Subject    string             `json:"subject"`
	Message    string             `json:"message"`
	File       inboxEvidence      `json:"file"`
	Attachment *downloadEmailFile `json:"attachment,omitempty"`
	// SendWithin is how many seconds a Send may take, so a page that lost
	// its answer waits that long before it offers another try.
	SendWithin int64 `json:"send_within"`
}

// downloadEmailFile is the original as the review shows it.
type downloadEmailFile struct {
	Name  string `json:"name"`
	Bytes int64  `json:"bytes"`
}

type downloadEmailResult struct {
	EmailOutcome
	Message string `json:"message"`
	// Where a refusal by Gmail is fixed, when it can be.
	Fix  string `json:"fix,omitempty"`
	Href string `json:"href,omitempty"`
	// Suggestion comes only with the direct answer to a Send that sent
	// (download_suggestions.go).
	Suggestion *sentSuggestion `json:"suggestion,omitempty"`
}

// emailResult is an outcome as the page shows it. Gmail's refusals for the
// account's sake lead to Settings → Google Account, where its permission is.
func emailResult(o EmailOutcome) downloadEmailResult {
	result := downloadEmailResult{EmailOutcome: o, Message: emailOutcomeMessage(o)}
	if o.State == "not_sent" {
		switch o.Reason {
		case "permission":
			result.Fix, result.Href = "Enable sending", "/settings#google-account"
		case "expired":
			result.Fix, result.Href = "Reconnect Gmail", "/settings#google-account"
		}
	}
	return result
}

// emailChanged refuses a review that no longer holds. what says which fact
// changed, so the page can say so: file, agent, account, expired, restart or
// review.
func emailChanged(what, message string) error {
	return &emailRefusal{status: http.StatusConflict, code: "email_changed", message: message + " Nothing was sent.", details: map[string]string{"what": what}}
}

type emailRefusal struct {
	status  int
	code    string
	message string
	details any
}

func (e *emailRefusal) Error() string { return e.message }

// isEmailRefusal says that err refused the request before anything was sent.
func isEmailRefusal(err error) bool {
	return errors.As(err, new(*emailRefusal)) || errors.As(err, new(*moveRefusal)) ||
		errors.As(err, new(*EmailFieldError)) || errors.As(err, new(*EmailUnavailable))
}

func writeEmailRefusal(w http.ResponseWriter, err error) {
	var refusal *emailRefusal
	var field *EmailFieldError
	var unavailable *EmailUnavailable
	switch {
	case errors.As(err, &refusal):
		writeJSON(w, refusal.status, orihttp.APIError{Code: refusal.code, Message: refusal.message, Details: refusal.details})
	case errors.As(err, &field):
		writeJSON(w, http.StatusBadRequest, orihttp.APIError{Code: "email_field", Message: field.Message, Details: field})
	case errors.As(err, &unavailable):
		writeJSON(w, http.StatusConflict, orihttp.APIError{Code: "email_unavailable", Message: unavailable.Message, Details: unavailable})
	case errors.As(err, new(*moveRefusal)):
		writeMoveRefusal(w, err)
	default:
		orihttp.InternalError(w, "Ori couldn’t do that. Nothing was sent.")
	}
}

// emailFrom is DownloadEmail.From with every failure said as a reason.
func (h *HTTPHandler) emailFrom(ctx context.Context) (EmailFrom, error) {
	from, err := h.downloadEmail.From(ctx)
	if err != nil && !errors.As(err, new(*EmailUnavailable)) {
		err = &EmailUnavailable{Reason: "unknown", Message: "Ori can’t tell which account would send this."}
	}
	return from, err
}

func (h *HTTPHandler) emailReady(w http.ResponseWriter, r *http.Request, body any) (DirectoryReference, bool) {
	ref, err := h.suggestionRequest(w, r, body)
	if err == nil && h.downloadEmail == nil {
		err = refuse(http.StatusServiceUnavailable, "Sending email is unavailable here. Copy the draft instead.")
	}
	if err != nil {
		writeEmailRefusal(w, err)
		return DirectoryReference{}, false
	}
	return ref, true
}

// DownloadEmailSender handles POST …/download-email/sender: who would send, or
// why nobody can. It asks neither Google nor a model.
func (h *HTTPHandler) DownloadEmailSender(w http.ResponseWriter, r *http.Request) {
	var req struct{}
	if _, ok := h.emailReady(w, r, &req); !ok {
		return
	}
	if from, err := h.emailFrom(r.Context()); err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"unavailable": err})
	} else {
		writeJSON(w, http.StatusOK, map[string]any{"from": from, "max_file_bytes": DownloadEmailFileBytes})
	}
}

// DownloadEmailReview handles POST …/download-email/review: the email as it
// will go out, sealed. Nothing is sent and nothing is kept.
func (h *HTTPHandler) DownloadEmailReview(w http.ResponseWriter, r *http.Request) {
	var req downloadEmailBody
	ref, ok := h.emailReady(w, r, &req)
	if !ok {
		return
	}
	review, err := h.downloadEmailReview(r.Context(), ref, req)
	if err != nil {
		writeEmailRefusal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, review)
}

func (h *HTTPHandler) downloadEmailReview(ctx context.Context, ref DirectoryReference, req downloadEmailBody) (*downloadEmailReview, error) {
	if req.Review != nil {
		return nil, refuse(http.StatusBadRequest, "Review the email again.")
	}
	items := []linkedMoveBodyItem{req.Item}
	if parent, err := selectionParent(items); err != nil || parent != "" {
		return nil, refuse(http.StatusBadRequest, "Choose one loose file in Downloads.")
	}
	email, err := h.downloadEmail.Check(OutgoingEmail{To: req.To, Subject: req.Subject, Body: req.Message})
	if err != nil {
		return nil, err
	}
	rootID, versions, expires, err := h.inboxChatVersions(ref, items)
	if err != nil {
		return nil, emailChanged("file", "This file changed or left Downloads.")
	}
	var attachment *downloadEmailFile
	digest := ""
	if req.Attach {
		if versions[0].Bytes > DownloadEmailFileBytes {
			return nil, &EmailFieldError{Field: "attach", Message: fileTooBig(versions[0].Bytes)}
		}
		// Read once to tie the review to these bytes; they are not kept.
		if digest, err = originalDigest(ref, req.Item.Path, rootID, versions[0]); err != nil {
			return nil, emailChanged("file", "This file changed while Ori read it.")
		}
		attachment = &downloadEmailFile{Name: path.Base(req.Item.Path), Bytes: versions[0].Bytes}
	}
	lead := h.downloadsLead(ref.WorkspaceID)
	if lead == "" {
		return nil, emailChanged("agent", "No agent helps with Downloads now.")
	}
	from, err := h.emailFrom(ctx)
	if err != nil {
		return nil, err
	}
	seal := downloadEmailSeal{
		ID: uuid.NewString(), Issued: time.Now().Unix(), Lead: lead,
		AccountID: from.AccountID, FromName: from.Name, FromAddress: from.Address, Digest: digest,
	}
	sealed := downloadEmailBody{Item: req.Item, To: email.To, Subject: email.Subject, Message: email.Body, Attach: req.Attach}
	seal.Token = h.sealEmail(ref, sealed, seal, expires)
	return &downloadEmailReview{
		Review: seal, Expires: expires, From: from,
		To: email.To, Subject: email.Subject, Message: email.Body, Attachment: attachment,
		SendWithin: int64(sendWithin(req.Attach) / time.Second),
		File:       inboxEvidence{Name: req.Item.Path, Bytes: versions[0].Bytes, Modified: time.Unix(0, versions[0].Modified).UTC()},
	}, nil
}

// sealEmail signs everything the review shows and stands on. The item's
// selection is signed for the file's version, so the seal holds that too, and
// an attached original's bytes by their digest.
func (h *HTTPHandler) sealEmail(ref DirectoryReference, req downloadEmailBody, seal downloadEmailSeal, expires int64) string {
	return h.signLinked(ref, "", seal.ID, "download-email", []any{
		seal.Issued, seal.Lead, seal.AccountID, seal.FromName, seal.FromAddress,
		req.Item, req.To, req.Subject, req.Message, req.Attach, seal.Digest,
	}, expires)
}

// readOriginal reads the file the review named, at the version it saw. The
// file stays in Downloads as it is.
func readOriginal(ref DirectoryReference, name, rootID string, version SourceVersion) ([]byte, error) {
	file, err := ReadVersionedFile(ref.Path, name, DownloadEmailFileBytes, rootID, version)
	return file.Data, err
}

func originalDigest(ref DirectoryReference, name, rootID string, version SourceVersion) (string, error) {
	data, err := readOriginal(ref, name, rootID, version)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:]), nil
}

// fileTooBig says it in the unit the Mailroom shows sizes in.
func fileTooBig(bytes int64) string {
	mib := func(n int64) string { return fmt.Sprintf("%.1f MiB", float64(n)/(1<<20)) }
	limit, size := mib(DownloadEmailFileBytes), mib(bytes)
	if size == limit {
		return "Gmail sends attachments up to " + limit + ", and this file is just over that."
	}
	return "Gmail sends attachments up to " + limit + ". This file is " + size + "."
}

// DownloadEmailSend handles POST …/download-email/send: one press on Send. It
// goes on when the page is closed or reloaded, and never sends twice.
func (h *HTTPHandler) DownloadEmailSend(w http.ResponseWriter, r *http.Request) {
	var req downloadEmailBody
	ref, ok := h.emailReady(w, r, &req)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), sendWithin(req.Attach))
	defer cancel()
	outcome, err := h.downloadEmailSend(ctx, ref, req)
	switch {
	case errors.Is(err, ErrEmailUsed):
		writeJSON(w, http.StatusConflict, orihttp.APIError{Code: "email_used",
			Message: "This review was already used. Nothing was sent again.",
			Details: emailResult(outcome)})
	case isEmailRefusal(err) || outcome.ID == "":
		writeEmailRefusal(w, err)
	default:
		// Sent, not sent or not known: each is an answer, not a failure.
		result := emailResult(outcome)
		if err == nil && outcome.State == "sent" {
			result.Suggestion = h.offerAfterSend(ref, req)
		}
		writeJSON(w, http.StatusOK, result)
	}
}

func (h *HTTPHandler) downloadEmailSend(ctx context.Context, ref DirectoryReference, req downloadEmailBody) (EmailOutcome, error) {
	seal := req.Review
	if seal == nil || seal.ID == "" || seal.Token == "" {
		return EmailOutcome{}, refuse(http.StatusBadRequest, "Review the email before you send it.")
	}
	expires, fresh := linkedExpiry(seal.Token, time.Now())
	if !hmac.Equal([]byte(seal.Token), []byte(h.sealEmail(ref, req, *seal, expires))) {
		if seal.Issued > 0 && seal.Issued < processStarted.Unix() {
			return EmailOutcome{}, emailChanged("restart", "Ori restarted since you reviewed this email. Review it again.")
		}
		return EmailOutcome{}, emailChanged("review", "This review is no longer current. Review the email again.")
	}
	if !fresh {
		return EmailOutcome{}, emailChanged("expired", "This review expired. Review the email again.")
	}
	outcome, err := h.downloadEmail.Send(ctx, seal.ID, seal.AccountID, func(ctx context.Context) (OutgoingEmail, error) {
		return h.emailStillReviewed(ctx, ref, req)
	})
	if errors.Is(err, ErrEmailNotAuthorized) {
		// The send policy refused before anything else was checked: say what
		// changed about HQ's account.
		return outcome, h.accountChanged(ctx, seal)
	}
	return outcome, err
}

// accountChanged says how HQ's account differs from the one a review named.
func (h *HTTPHandler) accountChanged(ctx context.Context, seal *downloadEmailSeal) error {
	from, err := h.emailFrom(ctx)
	var unavailable *EmailUnavailable
	switch {
	case errors.As(err, &unavailable):
		return emailChanged("account", unavailable.Message)
	case from.AccountID != seal.AccountID || !strings.EqualFold(from.Address, seal.FromAddress) || from.Name != seal.FromName:
		return emailChanged("account", "Personal HQ sends from another account now.")
	default:
		return emailChanged("account", "Personal HQ can’t send from this account now.")
	}
}

// emailStillReviewed checks again, right before sending, everything the review
// rests on: the file and the folder's access, the agent, HQ's account and its
// permission. It returns the email as it goes out.
func (h *HTTPHandler) emailStillReviewed(ctx context.Context, ref DirectoryReference, req downloadEmailBody) (OutgoingEmail, error) {
	seal := req.Review
	rootID, versions, _, err := h.inboxChatVersions(ref, []linkedMoveBodyItem{req.Item})
	if err != nil {
		return OutgoingEmail{}, emailChanged("file", "This file changed or left Downloads since you reviewed the email.")
	}
	var file *OutgoingFile
	if req.Attach {
		// The very bytes the review was tied to, or nothing is sent. They
		// go no further than this one send.
		data, err := readOriginal(ref, req.Item.Path, rootID, versions[0])
		sum := sha256.Sum256(data)
		if err != nil || seal.Digest == "" || !hmac.Equal([]byte(hex.EncodeToString(sum[:])), []byte(seal.Digest)) {
			return OutgoingEmail{}, emailChanged("file", "This file’s contents changed since you reviewed the email.")
		}
		file = &OutgoingFile{Name: path.Base(req.Item.Path), Data: data}
	}
	if lead := h.downloadsLead(ref.WorkspaceID); lead != seal.Lead {
		if lead == "" {
			return OutgoingEmail{}, emailChanged("agent", "No agent helps with Downloads now.")
		}
		return OutgoingEmail{}, emailChanged("agent", lead+" helps with Downloads now, not "+seal.Lead+".")
	}
	from, err := h.emailFrom(ctx)
	if err != nil || from.AccountID != seal.AccountID || !strings.EqualFold(from.Address, seal.FromAddress) || from.Name != seal.FromName {
		return OutgoingEmail{}, h.accountChanged(ctx, seal)
	}
	return OutgoingEmail{
		FromName: from.Name, FromAddress: from.Address,
		To: req.To, Subject: req.Subject, Body: req.Message, File: file,
	}, nil
}

// DownloadEmailOutcome handles POST …/download-email/outcome: what became of a
// send, for a page that was reloaded or closed while it went out.
func (h *HTTPHandler) DownloadEmailOutcome(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID string `json:"id"`
		// Since is when the page pressed Send, in milliseconds, so a send Ori
		// has no record of is said for the reason it has none.
		Since int64 `json:"since,omitempty"`
	}
	if _, ok := h.emailReady(w, r, &req); !ok {
		return
	}
	outcome, ok := h.downloadEmail.Outcome(r.Context(), req.ID)
	if !ok {
		outcome = EmailOutcome{ID: req.ID, State: "unknown", Reason: unrecordedReason(req.Since, time.Now())}
	}
	writeJSON(w, http.StatusOK, emailResult(outcome))
}

// unrecordedReason says why Ori holds no outcome for a send pressed at since:
// it started again after that, a day has passed, or the send never reached it
// as a send (it may still have been refused, as an expired review is, before
// anything was recorded). In each case the result stays "not known".
func unrecordedReason(since int64, now time.Time) string {
	pressed := time.UnixMilli(since)
	switch {
	case since > 0 && pressed.Before(processStarted):
		return "restarted"
	case since > 0 && now.Sub(pressed) > 24*time.Hour:
		return "forgotten"
	default:
		return "unrecorded"
	}
}

// downloadsLead is the agent who helps with Downloads, whether or not it has a
// model: sending needs none. A lead whose agent is gone is nobody, as the
// Mailroom shows it.
func (h *HTTPHandler) downloadsLead(workspaceID string) string {
	ws, err := h.store.Get(workspaceID)
	if err != nil || ws == nil {
		return ""
	}
	name := ws.EntryAgentName()
	if h.downloadLead != nil && h.downloadLead(ws.ID, name) == nil {
		return ""
	}
	return name
}

// emailOutcomeMessage says in words what became of a send.
func emailOutcomeMessage(o EmailOutcome) string {
	const unknown = "Ori can’t tell whether this email was sent. Look in Gmail’s Sent folder before you send it again."
	switch o.State {
	case "sending":
		return "This email is still being sent."
	case "sent":
		return "Sent."
	case "unknown":
		switch o.Reason {
		case "restarted":
			return "Ori started again after you pressed Send, so it can’t tell whether this email was sent. Look in Gmail’s Sent folder before you send it again."
		case "forgotten":
			return "Ori keeps what became of a send for a day, so it can’t tell whether this email was sent. Look in Gmail’s Sent folder before you send it again."
		case "unrecorded":
			return "Ori has no record of sending this email: your Send may never have reached it. Look in Gmail’s Sent folder before you send it again."
		}
		return unknown
	}
	switch o.Reason {
	case "permission":
		return "Gmail refused to send it: this account may only read mail. Nothing was sent."
	case "expired":
		return "Gmail needs you to connect this account again. Nothing was sent."
	case "rate_limited":
		return "Gmail asked Ori to wait before sending more. Nothing was sent."
	case "unreachable":
		return "Ori couldn’t reach Gmail. Nothing was sent."
	case "too_slow":
		return "The upload took too long and stopped before Gmail had all of it. Nothing was sent."
	case "local":
		return "Ori couldn’t prepare the email for Gmail. Nothing was sent."
	case "disconnected":
		return "Personal HQ’s mailbox isn’t connected. Nothing was sent."
	case "unauthorized":
		return "Personal HQ can’t send from this account now. Nothing was sent."
	case "changed":
		return "Something changed since the review. Nothing was sent."
	case "invalid":
		return "This email can’t be sent as it is. Nothing was sent."
	default:
		return "Gmail refused this email. Nothing was sent."
	}
}
