package mailbox

import (
	"bytes"
	"encoding/base64"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net/mail"
	"strings"
	"testing"
	"time"
)

func TestRecipientAddressTakesOneTypedAddress(t *testing.T) {
	for typed, want := range map[string]string{
		"sarah@example.com":            "sarah@example.com",
		"  sarah@example.com ":         "sarah@example.com",
		"Sarah <sarah@example.co.kr>":  "sarah@example.co.kr",
		"s.kim+bills@mail.example.org": "s.kim+bills@mail.example.org",
	} {
		if got, err := RecipientAddress(typed); err != nil || got != want {
			t.Errorf("%q = %q, %v; want %q", typed, got, err, want)
		}
	}
	for _, typed := range []string{"", "Sarah", "sarah@", "sarah@example", "a@b.com, c@d.com", "a@b.com; c@d.com",
		"sarah@example..com", "sarah@.example.com", "새라@example.com", "sarah@예시.com", "sarah@example.com\r\nBcc: x@y.com"} {
		if got, err := RecipientAddress(typed); !errors.Is(err, ErrNewEmailAddress) {
			t.Errorf("%q accepted as %q", typed, got)
		}
	}
}

func TestNewEmailCheckRefusesWhatCannotGoOut(t *testing.T) {
	long := strings.Repeat("x", MaxNewEmailSubjectBytes+1)
	for name, change := range map[string]func(*NewEmail){
		"no subject":     func(e *NewEmail) { e.Subject = "  " },
		"long subject":   func(e *NewEmail) { e.Subject = long },
		"no message":     func(e *NewEmail) { e.Body = "\n" },
		"long message":   func(e *NewEmail) { e.Body = strings.Repeat("y", MaxNewEmailBodyBytes+1) },
		"no recipient":   func(e *NewEmail) { e.To = "" },
		"no sender":      func(e *NewEmail) { e.FromAddress = "" },
		"unnamed file":   func(e *NewEmail) { e.Attachment = &Attachment{Data: []byte("x")} },
		"broken subject": func(e *NewEmail) { e.Subject = "\xff\xfe" },
	} {
		e := sampleNewEmail()
		change(&e)
		if _, err := BuildNewEmail(e, time.Now()); err == nil {
			t.Errorf("%s: built", name)
		}
	}
}

func TestBuildNewEmailWritesAnyScript(t *testing.T) {
	e := sampleNewEmail()
	e.FromName = "이재민"
	e.Subject = strings.Repeat("노스스타 송장 승인 요청 ", 12) + "=?UTF-8?B?eA==?="
	e.Body = "안녕하세요 Sarah,\r\n\r\n=ends with an equals sign=\nBye"
	raw, err := BuildNewEmail(e, time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range strings.Split(string(raw), "\r\n") {
		if len(line) > 998 {
			t.Fatalf("a line of %d bytes", len(line))
		}
	}
	head, _, _ := strings.Cut(string(raw), "\r\n\r\n")
	for _, line := range strings.Split(head, "\r\n") {
		if len(line) > 78 && !strings.HasPrefix(line, "From:") {
			t.Fatalf("header line of %d characters: %q", len(line), line)
		}
	}
	msg, err := mail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	var dec mime.WordDecoder
	subject, err := dec.DecodeHeader(msg.Header.Get("Subject"))
	if err != nil || subject != oneLine(e.Subject) {
		t.Fatalf("subject = %q, %v", subject, err)
	}
	if msg.Header.Get("Date") != "Sun, 20 Dec 2026 09:00:00 +0000" || msg.Header.Get("MIME-Version") != "1.0" {
		t.Fatalf("headers %v", msg.Header)
	}
	body, _ := io.ReadAll(quotedprintable.NewReader(msg.Body))
	if string(body) != "안녕하세요 Sarah,\r\n\r\n=ends with an equals sign=\r\nBye" {
		t.Fatalf("body = %q", body)
	}
}

func TestBuildNewEmailKeepsHeadersOnTheirLines(t *testing.T) {
	e := sampleNewEmail()
	e.Subject = "Invoice\r\nBcc: everyone@example.com"
	e.FromName = "Jamie\nBcc: x@y.com"
	raw, err := BuildNewEmail(e, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	msg, _ := mail.ReadMessage(bytes.NewReader(raw))
	if msg.Header.Get("Bcc") != "" || msg.Header.Get("Subject") != "Invoice Bcc: everyone@example.com" {
		t.Fatalf("header injected: %v", msg.Header)
	}
}

func TestBuildNewEmailAttachesTheExactBytes(t *testing.T) {
	data := []byte("%PDF-1.4\n\x00\xff binary \r\n bytes")
	e := sampleNewEmail()
	e.Attachment = &Attachment{Name: "노스스타 송장 1042.pdf", Data: data}
	raw, err := BuildNewEmail(e, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	msg, _ := mail.ReadMessage(bytes.NewReader(raw))
	media, params, err := mime.ParseMediaType(msg.Header.Get("Content-Type"))
	if err != nil || media != "multipart/mixed" {
		t.Fatalf("Content-Type %q", msg.Header.Get("Content-Type"))
	}
	parts := multipart.NewReader(msg.Body, params["boundary"])
	text, _ := parts.NextPart()
	if body, _ := io.ReadAll(text); string(body) != e.Body {
		t.Fatalf("text = %q", body)
	}
	file, err := parts.NextPart()
	if err != nil {
		t.Fatal(err)
	}
	if file.FileName() != "노스스타 송장 1042.pdf" {
		t.Fatalf("file name = %q", file.FileName())
	}
	if kind, _, _ := mime.ParseMediaType(file.Header.Get("Content-Type")); kind != "application/pdf" {
		t.Fatalf("type = %q", kind)
	}
	got, _ := io.ReadAll(file) // multipart decodes quoted-printable by itself, not base64
	decoded, err := base64.StdEncoding.DecodeString(strings.NewReplacer("\r", "", "\n", "").Replace(string(got)))
	if err != nil || !bytes.Equal(decoded, data) {
		t.Fatalf("bytes differ: %v", err)
	}
	if _, err := parts.NextPart(); err != io.EOF {
		t.Fatalf("more parts: %v", err)
	}
}

func TestBuildNewEmailRefusesMoreThanGmailTakes(t *testing.T) {
	e := sampleNewEmail()
	e.Attachment = &Attachment{Name: "huge.mov", Data: make([]byte, MaxAttachmentBytes+1)}
	if _, err := BuildNewEmail(e, time.Now()); !errors.Is(err, ErrNewEmailTooBig) {
		t.Fatalf("err = %v", err)
	}
	// The largest file Gmail takes still fits, with the longest text.
	e.Attachment.Data = e.Attachment.Data[:MaxAttachmentBytes]
	e.Body = strings.Repeat("é", MaxNewEmailBodyBytes/2)
	e.Subject = strings.Repeat("송", MaxNewEmailSubjectBytes/3)
	raw, err := BuildNewEmail(e, time.Now())
	if err != nil || len(raw) > MaxNewEmailBytes || e.EncodedSize() > MaxNewEmailBytes {
		t.Fatalf("largest email: %d bytes (estimated %d), %v", len(raw), e.EncodedSize(), err)
	}
	if len(raw) > e.EncodedSize() {
		t.Fatalf("the estimate %d is below the real size %d", e.EncodedSize(), len(raw))
	}
}
