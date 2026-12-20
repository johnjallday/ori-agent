package mailbox

import (
	"bytes"
	"context"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/mail"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/oauth2"
)

// standIn is Gmail on this Mac: it keeps every message it is sent.
type standIn struct {
	mu       sync.Mutex
	requests int
	messages [][]byte
	queries  []string
}

func (s *standIn) count() (int, int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.requests, len(s.messages)
}

// take reads one upload and keeps the message in it.
func (s *standIn) take(t *testing.T, r *http.Request) {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.requests++
	s.queries = append(s.queries, r.URL.Path+"?"+r.URL.RawQuery)
	media, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "multipart/related" {
		t.Errorf("upload Content-Type = %q", r.Header.Get("Content-Type"))
		return
	}
	parts := multipart.NewReader(r.Body, params["boundary"])
	for {
		part, err := parts.NextPart()
		if err != nil {
			return
		}
		body, _ := io.ReadAll(part)
		if part.Header.Get("Content-Type") == "message/rfc822" {
			s.messages = append(s.messages, body)
		}
	}
}

func newStandInGmail(t *testing.T, answer func(w http.ResponseWriter, r *http.Request)) (*GmailProvider, *standIn, *httptest.Server) {
	t.Helper()
	got := &standIn{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got.take(t, r)
		answer(w, r)
	}))
	t.Cleanup(srv.Close)
	g := NewGmailProvider(staticResolver{})
	if err := g.UseLocalEndpoint(srv.URL); err != nil {
		t.Fatal(err)
	}
	return g, got, srv
}

func sent(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = io.WriteString(w, `{"id":"m-1","threadId":"t-1"}`)
}

func TestGmailSendNewSendsOneMessageInOneRequest(t *testing.T) {
	g, got, _ := newStandInGmail(t, sent)
	email := sampleNewEmail()
	email.Subject = "노스스타 송장 #1042 승인 요청"
	email.FromName = "이재민"
	email.Body = "안녕하세요,\n\n승인 부탁드립니다.\nThanks"
	result, err := g.SendNew(context.Background(), testAccount(), email)
	if err != nil || result.ProviderMessageID != "m-1" {
		t.Fatalf("SendNew = %+v, %v", result, err)
	}
	requests, messages := got.count()
	if requests != 1 || messages != 1 {
		t.Fatalf("requests %d, messages %d; want 1 and 1", requests, messages)
	}
	if q := got.queries[0]; !strings.HasPrefix(q, "/upload/gmail/v1/users/me/messages/send?") || !strings.Contains(q, "uploadType=multipart") {
		t.Fatalf("upload went to %s", q)
	}
	msg, err := mail.ReadMessage(bytes.NewReader(got.messages[0]))
	if err != nil {
		t.Fatal(err)
	}
	var dec mime.WordDecoder
	subject, _ := dec.DecodeHeader(msg.Header.Get("Subject"))
	from, _ := mail.ParseAddress(msg.Header.Get("From"))
	if subject != email.Subject || from.Name != "이재민" || from.Address != "jamie@example.com" || msg.Header.Get("To") != "sarah@example.com" {
		t.Fatalf("headers: subject %q, from %+v, to %q", subject, from, msg.Header.Get("To"))
	}
}

func TestGmailSendNewSortsWhatHappened(t *testing.T) {
	answer := func(status int, body string) func(http.ResponseWriter, *http.Request) {
		return func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(status)
			_, _ = io.WriteString(w, body)
		}
	}
	cases := []struct {
		name   string
		answer func(http.ResponseWriter, *http.Request)
		notOut error // nil: the result is not known
	}{
		{"refused as read-only", answer(403, `{"error":{"code":403,"message":"Insufficient Permission"}}`), ErrPermissionDenied},
		{"signed out", answer(401, `{"error":{"code":401,"message":"Invalid Credentials"}}`), ErrExpired},
		{"refused", answer(400, `{"error":{"code":400,"message":"Invalid To header"}}`), ErrProvider},
		{"too many", answer(429, `{"error":{"code":429,"message":"Rate Limit Exceeded"}}`), ErrRateLimited},
		{"Gmail's own error", answer(503, `{"error":{"code":503,"message":"Backend Error"}}`), nil},
		{"unreadable answer", answer(200, `{"id":`), nil},
		{"answer without an id", answer(200, `{}`), nil},
		{"a redirect", func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "/elsewhere", http.StatusTemporaryRedirect)
		}, nil},
		{"taken, then the connection dropped", func(w http.ResponseWriter, _ *http.Request) {
			conn, _, err := http.NewResponseController(w).Hijack()
			if err == nil {
				_ = conn.Close()
			}
		}, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			g, got, _ := newStandInGmail(t, tc.answer)
			_, err := g.SendNew(context.Background(), testAccount(), sampleNewEmail())
			var no *NotSentError
			switch {
			case tc.notOut == nil && (errors.As(err, &no) || !errors.Is(err, ErrDeliveryUnknown)):
				t.Fatalf("err = %v; want not known", err)
			case tc.notOut != nil && (!errors.As(err, &no) || !errors.Is(err, tc.notOut)):
				t.Fatalf("err = %v; want not sent: %v", err, tc.notOut)
			}
			if requests, _ := got.count(); requests != 1 {
				t.Fatalf("%d requests reached Gmail, want 1", requests)
			}
		})
	}
}

func TestGmailSendNewNothingLeftThisMac(t *testing.T) {
	t.Run("Gmail cannot be reached", func(t *testing.T) {
		g, _, srv := newStandInGmail(t, sent)
		srv.Close()
		_, err := g.SendNew(context.Background(), testAccount(), sampleNewEmail())
		if !errors.As(err, new(*NotSentError)) || !errors.Is(err, ErrUnreachable) {
			t.Fatalf("err = %v; want not sent, unreachable", err)
		}
	})
	t.Run("no credential", func(t *testing.T) {
		g := NewGmailProvider(staticResolver{err: ErrDisconnected})
		_, err := g.SendNew(context.Background(), testAccount(), sampleNewEmail())
		if !errors.As(err, new(*NotSentError)) || !errors.Is(err, ErrDisconnected) {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("the token is refused at refresh", func(t *testing.T) {
		g, got, _ := newStandInGmail(t, sent)
		g.resolver = refusedRefresh{}
		_, err := g.SendNew(context.Background(), testAccount(), sampleNewEmail())
		if !errors.As(err, new(*NotSentError)) || !errors.Is(err, ErrExpired) {
			t.Fatalf("err = %v", err)
		}
		if requests, _ := got.count(); requests != 0 {
			t.Fatalf("%d requests reached Gmail", requests)
		}
	})
	t.Run("an invalid message is not built", func(t *testing.T) {
		g, got, _ := newStandInGmail(t, sent)
		email := sampleNewEmail()
		email.To = "Sarah"
		_, err := g.SendNew(context.Background(), testAccount(), email)
		if !errors.As(err, new(*NotSentError)) || !errors.Is(err, ErrNewEmailAddress) {
			t.Fatalf("err = %v", err)
		}
		if requests, _ := got.count(); requests != 0 {
			t.Fatal("an invalid message was sent")
		}
	})
}

// A message over Google's 16 MiB upload chunk still goes in one request.
func TestGmailSendNewLargeAttachmentIsOneRequest(t *testing.T) {
	g, got, _ := newStandInGmail(t, sent)
	email := sampleNewEmail()
	email.Attachment = &Attachment{Name: "big.pdf", Data: bytes.Repeat([]byte{0xA5}, 17<<20)}
	if _, err := g.SendNew(context.Background(), testAccount(), email); err != nil {
		t.Fatal(err)
	}
	requests, messages := got.count()
	if requests != 1 || messages != 1 || !strings.Contains(got.queries[0], "uploadType=multipart") {
		t.Fatalf("requests %d, messages %d, %v", requests, messages, got.queries)
	}
}

// Time running out while the message is still being written is "not sent",
// and said as too slow, not as Gmail being out of reach.
func TestGmailSendNewOutOfTimeMidUploadIsNotSent(t *testing.T) {
	release := make(chan struct{})
	g, _, _ := newStandInGmail(t, func(w http.ResponseWriter, _ *http.Request) {})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-release // read nothing while the client writes
	}))
	t.Cleanup(func() { close(release); srv.Close() })
	if err := g.UseLocalEndpoint(srv.URL); err != nil {
		t.Fatal(err)
	}
	email := sampleNewEmail()
	email.Attachment = &Attachment{Name: "big.pdf", Data: bytes.Repeat([]byte{0x42}, 17<<20)}
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	_, err := g.SendNew(ctx, testAccount(), email)
	if !errors.As(err, new(*NotSentError)) || !errors.Is(err, ErrTimeout) {
		t.Fatalf("err = %v; want not sent, timed out", err)
	}
}

type refusedRefresh struct{}

func (refusedRefresh) TokenSource(context.Context, string) (oauth2.TokenSource, error) {
	return refusingTokens{}, nil
}

type refusingTokens struct{}

func (refusingTokens) Token() (*oauth2.Token, error) {
	return nil, &oauth2.RetrieveError{ErrorCode: "invalid_grant"}
}

func TestGmailUseLocalEndpointAcceptsThisMacOnly(t *testing.T) {
	for _, ok := range []string{"http://127.0.0.1:9000", "http://127.0.0.1:9000/", "https://[::1]:8443/", "http://127.4.5.6:1/"} {
		if err := NewGmailProvider(nil).UseLocalEndpoint(ok); err != nil {
			t.Errorf("%s refused: %v", ok, err)
		}
	}
	for _, no := range []string{"", "http://localhost:9000", "http://192.168.1.5:9000", "https://gmail.googleapis.com/",
		"file:///tmp/x", "http://user:pw@127.0.0.1:9000", "ftp://127.0.0.1/", "http://127.0.0.1:9000/?x=1", "127.0.0.1:9000"} {
		if err := NewGmailProvider(nil).UseLocalEndpoint(no); err == nil {
			t.Errorf("%s accepted", no)
		}
	}
}
