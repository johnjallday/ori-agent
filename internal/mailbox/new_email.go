package mailbox

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net/mail"
	"net/textproto"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

// A new email is not a reply: it starts a thread, names its sender, goes to one
// address the person typed and may carry one file. Its content is never stored;
// the broker keeps only what became of it (NewEmailRecord).

// NewEmail is one new message as it will go out.
type NewEmail struct {
	FromName    string
	FromAddress string
	To          string
	Subject     string
	Body        string
	Attachment  *Attachment
}

// Attachment is one file, sent with the bytes it had when it was read.
type Attachment struct {
	Name        string
	ContentType string
	Data        []byte
}

// Bounds of a new email. A subject longer than MaxNewEmailSubjectBytes could not
// stay on one header line as plain text.
const (
	MaxNewEmailSubjectBytes = 900
	MaxNewEmailBodyBytes    = 64 << 10
	// MaxNewEmailBytes is what Gmail's API takes for a whole message upload,
	// after encoding (maxSize of gmail.users.messages.send).
	MaxNewEmailBytes = 36_700_160
	// MaxAttachmentBytes is Gmail's documented limit for attachments. Encoded,
	// such a file still fits in MaxNewEmailBytes with the longest text.
	MaxAttachmentBytes = 25_000_000
)

// Delivery is what became of a new email.
type Delivery string

const (
	DeliverySending Delivery = "sending"
	DeliverySent    Delivery = "sent"
	// DeliveryNotSent means nothing complete reached Gmail, or Gmail refused it.
	DeliveryNotSent Delivery = "not_sent"
	// DeliveryUnknown means the message may have reached Gmail and Ori cannot
	// tell whether it went out.
	DeliveryUnknown Delivery = "unknown"
)

// ErrDeliveryUnknown is a send whose result Ori cannot tell.
var ErrDeliveryUnknown = errors.New("mailbox: the message may have been sent")

// NotSentError marks a send that provably did not go out. Only a sender that
// can prove it returns one; every other error from a send means "not known".
type NotSentError struct{ Reason error }

func (e *NotSentError) Error() string {
	if e == nil || e.Reason == nil {
		return "mailbox: not sent"
	}
	return "mailbox: not sent: " + e.Reason.Error()
}

func (e *NotSentError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Reason
}

func notSent(reason error) error { return &NotSentError{Reason: reason} }

// NewEmailSender sends new messages. It is apart from MailSender, which sends
// replies, so that a reply wiring never gains it.
type NewEmailSender interface {
	SendNew(ctx context.Context, account Account, email NewEmail) (SendResult, error)
}

// Problems with a new email that are found before anything is sent.
var (
	ErrNewEmailAddress = errors.New("mailbox: the recipient is not one valid address")
	ErrNewEmailSubject = errors.New("mailbox: the subject is empty or too long")
	ErrNewEmailBody    = errors.New("mailbox: the message is empty or too long")
	ErrNewEmailTooBig  = errors.New("mailbox: the email is larger than Gmail sends")
)

// RecipientAddress checks what a person typed as To and returns the one address
// it names. A display name is dropped; several addresses, a name alone or an
// address without a domain are refused. Only Latin letters are accepted, which
// is what every mail server takes in a header.
func RecipientAddress(typed string) (string, error) {
	typed = strings.TrimSpace(typed)
	if typed == "" || strings.ContainsAny(typed, ",;\r\n") {
		return "", ErrNewEmailAddress
	}
	parsed, err := mail.ParseAddress(typed)
	if err != nil {
		return "", ErrNewEmailAddress
	}
	address := parsed.Address
	local, domain, ok := strings.Cut(address, "@")
	if !ok || local == "" || !strings.Contains(domain, ".") || strings.HasPrefix(domain, ".") ||
		strings.HasSuffix(domain, ".") || strings.Contains(domain, "..") {
		return "", ErrNewEmailAddress
	}
	for _, r := range address {
		if r <= ' ' || r > '~' {
			return "", ErrNewEmailAddress
		}
	}
	return address, nil
}

// Check says whether the email can be built as it is, before any account is
// used.
func (e NewEmail) Check() error {
	if _, err := RecipientAddress(e.To); err != nil {
		return err
	}
	if _, err := RecipientAddress(e.FromAddress); err != nil {
		return ErrNewEmailAddress
	}
	subject := strings.TrimSpace(e.Subject)
	if subject == "" || len(subject) > MaxNewEmailSubjectBytes || !utf8.ValidString(subject) {
		return ErrNewEmailSubject
	}
	if strings.TrimSpace(e.Body) == "" || len(e.Body) > MaxNewEmailBodyBytes || !utf8.ValidString(e.Body) {
		return ErrNewEmailBody
	}
	if a := e.Attachment; a != nil {
		if strings.TrimSpace(a.Name) == "" || !utf8.ValidString(a.Name) {
			return errors.New("mailbox: the attachment has no name")
		}
		if len(a.Data) > MaxAttachmentBytes {
			return ErrNewEmailTooBig
		}
	}
	return nil
}

// EncodedSize is at least the size of the whole message once encoded, without
// building it: headers, the text in quoted-printable (at most three
// characters a byte, plus soft line breaks) and the file in base64 lines of 76.
func (e NewEmail) EncodedSize() int {
	size := 8<<10 + len(e.Subject)*2 + len(e.Body)*4
	if e.Attachment != nil {
		chars := (len(e.Attachment.Data) + 2) / 3 * 4
		size += chars + 2*((chars+75)/76) + len(e.Attachment.Name)*6
	}
	return size
}

// BuildNewEmail renders the message: From with the sender's name, one To, an
// encoded subject that a non-Latin script survives, and the text as UTF-8 in
// quoted-printable. With an attachment it is multipart/mixed, with the file's
// name encoded for any script.
func BuildNewEmail(e NewEmail, date time.Time) ([]byte, error) {
	if err := e.Check(); err != nil {
		return nil, err
	}
	if e.EncodedSize() > MaxNewEmailBytes {
		return nil, ErrNewEmailTooBig
	}
	to, _ := RecipientAddress(e.To)
	from := (&mail.Address{Name: oneLine(e.FromName), Address: strings.TrimSpace(e.FromAddress)}).String()

	var b bytes.Buffer
	b.WriteString("From: " + from + "\r\n")
	b.WriteString("To: " + to + "\r\n")
	b.WriteString("Subject: " + encodeHeaderText(oneLine(e.Subject), len("Subject: ")) + "\r\n")
	b.WriteString("Date: " + date.Format(time.RFC1123Z) + "\r\n")
	b.WriteString("MIME-Version: 1.0\r\n")

	if e.Attachment == nil {
		b.WriteString("Content-Type: text/plain; charset=\"UTF-8\"\r\n")
		b.WriteString("Content-Transfer-Encoding: quoted-printable\r\n\r\n")
		if err := writeQuotedPrintable(&b, e.Body); err != nil {
			return nil, err
		}
		return b.Bytes(), nil
	}

	parts := multipart.NewWriter(&b)
	b.WriteString("Content-Type: multipart/mixed; boundary=\"" + parts.Boundary() + "\"\r\n\r\n")
	text, err := parts.CreatePart(textproto.MIMEHeader{
		"Content-Type":              {"text/plain; charset=\"UTF-8\""},
		"Content-Transfer-Encoding": {"quoted-printable"},
	})
	if err != nil {
		return nil, err
	}
	if err := writeQuotedPrintable(text, e.Body); err != nil {
		return nil, err
	}
	name := oneLine(e.Attachment.Name)
	disposition := mime.FormatMediaType("attachment", map[string]string{"filename": name})
	if disposition == "" {
		return nil, errors.New("mailbox: the attachment's name cannot be written")
	}
	file, err := parts.CreatePart(textproto.MIMEHeader{
		"Content-Type":              {attachmentType(name, e.Attachment.ContentType)},
		"Content-Disposition":       {disposition},
		"Content-Transfer-Encoding": {"base64"},
	})
	if err != nil {
		return nil, err
	}
	if err := writeBase64Lines(file, e.Attachment.Data); err != nil {
		return nil, err
	}
	if err := parts.Close(); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

// HeaderLine is a header value as it goes out: one line, its spaces single,
// whatever was typed. A review shows the subject this way.
func HeaderLine(v string) string { return oneLine(v) }

func oneLine(v string) string {
	return strings.Join(strings.Fields(strings.NewReplacer("\r", " ", "\n", " ").Replace(v)), " ")
}

// encodeHeaderText leaves plain Latin text as it is and writes anything else as
// encoded words, folded onto lines of their own of at most 78 characters; the
// first shares its line with the header's name, of length used. Text that looks
// like an encoded word is encoded too, so it is read as typed.
func encodeHeaderText(v string, used int) string {
	plain := !strings.Contains(v, "=?")
	for _, r := range v {
		if r < ' ' || r > '~' {
			plain = false
			break
		}
	}
	if plain {
		return v
	}
	const wrapper = len("=?UTF-8?B??=")
	// Bytes that fit in one word: 3 for every 4 characters of base64.
	fits := func(room int) int { return (room - wrapper) / 4 * 3 }
	limit := fits(78 - used)
	var words []string
	var chunk []byte
	flush := func() {
		if len(chunk) > 0 {
			words = append(words, "=?UTF-8?B?"+base64.StdEncoding.EncodeToString(chunk)+"?=")
			chunk = chunk[:0]
			limit = fits(78 - 1) // a folded line starts with one space
		}
	}
	for _, r := range v {
		var one [utf8.UTFMax]byte
		n := utf8.EncodeRune(one[:], r)
		if len(chunk)+n > limit {
			flush()
		}
		chunk = append(chunk, one[:n]...)
	}
	flush()
	return strings.Join(words, "\r\n ")
}

func writeQuotedPrintable(w io.Writer, body string) error {
	body = strings.ReplaceAll(strings.ReplaceAll(body, "\r\n", "\n"), "\r", "\n")
	qp := quotedprintable.NewWriter(w)
	if _, err := qp.Write([]byte(body)); err != nil {
		return err
	}
	return qp.Close()
}

func writeBase64Lines(w io.Writer, data []byte) error {
	encoded := base64.StdEncoding.EncodeToString(data)
	for len(encoded) > 0 {
		n := min(76, len(encoded))
		if _, err := fmt.Fprintf(w, "%s\r\n", encoded[:n]); err != nil {
			return err
		}
		encoded = encoded[n:]
	}
	return nil
}

// attachmentType is the file's media type, with its name for older readers.
func attachmentType(name, declared string) string {
	kind := strings.TrimSpace(declared)
	if kind == "" {
		kind = mime.TypeByExtension(strings.ToLower(filepath.Ext(name)))
	}
	media, params, err := mime.ParseMediaType(kind)
	if err != nil || media == "" {
		media, params = "application/octet-stream", map[string]string{}
	}
	params["name"] = name
	if typed := mime.FormatMediaType(media, params); typed != "" {
		return typed
	}
	return "application/octet-stream"
}
