package mailbox

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/url"
	"strings"
	"sync/atomic"
	"time"

	"golang.org/x/oauth2"
	gmailapi "google.golang.org/api/gmail/v1"
	"google.golang.org/api/googleapi"
	"google.golang.org/api/option"
)

var _ NewEmailSender = (*GmailProvider)(nil)

// SendNew sends a new message in exactly one request to Gmail and says whether
// it was sent, not sent or not known (see NotSentError). The upload is never
// split: Google's client resends chunks of a split upload by itself. Redirects
// are not followed, so the message cannot be posted twice.
func (g *GmailProvider) SendNew(ctx context.Context, account Account, email NewEmail) (SendResult, error) {
	raw, err := BuildNewEmail(email, time.Now())
	if err != nil {
		return SendResult{}, notSent(err)
	}
	if g == nil || g.resolver == nil {
		return SendResult{}, notSent(ErrDisconnected)
	}
	tokens, err := g.resolver.TokenSource(ctx, account.ID)
	if err != nil {
		return SendResult{}, notSent(err)
	}
	watch := &requestWatch{base: http.DefaultTransport}
	client := &http.Client{
		Transport:     &oauth2.Transport{Source: tokens, Base: watch},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	opts := []option.ClientOption{option.WithHTTPClient(client)}
	if g.endpointOverride != "" {
		opts = append(opts, option.WithEndpoint(g.endpointOverride))
	}
	svc, err := gmailapi.NewService(ctx, opts...)
	if err != nil {
		return SendResult{}, notSent(ErrLocalRequest)
	}
	if g.endpointOverride != "" {
		svc.BasePath = g.endpointOverride
	}
	sent, err := svc.Users.Messages.Send("me", &gmailapi.Message{}).
		Media(bytes.NewReader(raw), googleapi.ContentType("message/rfc822"), googleapi.ChunkSize(0)).
		Context(ctx).Do()
	if err != nil {
		return SendResult{}, classifyNewSend(err, watch.wrote.Load())
	}
	if sent == nil || strings.TrimSpace(sent.Id) == "" {
		return SendResult{}, fmt.Errorf("%w: Gmail's answer named no message", ErrDeliveryUnknown)
	}
	return SendResult{ProviderMessageID: sent.Id, ThreadID: sent.ThreadId, SentAt: time.Now().UTC()}, nil
}

// classifyNewSend sorts a failed send. Only what proves that nothing went out
// is "not sent": no token, a refused refresh, a request that was never written
// completely, or Gmail's own refusal (4xx). Everything else is not known.
func classifyNewSend(err error, wrote bool) error {
	var refresh *oauth2.RetrieveError
	if errors.As(err, &refresh) {
		// oauth2.Transport refreshes before it hands the request on.
		return notSent(ErrExpired)
	}
	var refused *googleapi.Error
	if errors.As(err, &refused) {
		if refused.Code >= 400 && refused.Code < 500 {
			return notSent(classifyGmailError(refused))
		}
		return fmt.Errorf("%w: Gmail answered %d", ErrDeliveryUnknown, refused.Code)
	}
	if !wrote {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
			return notSent(ErrTimeout)
		}
		return notSent(ErrUnreachable)
	}
	return ErrDeliveryUnknown
}

// Sends that never left this Mac complete.
var (
	// ErrUnreachable is a send whose request never completely reached Gmail.
	ErrUnreachable = errors.New("mailbox: Gmail could not be reached")
	// ErrLocalRequest is a send Ori could not even prepare.
	ErrLocalRequest = errors.New("mailbox: the request to Gmail could not be prepared")
)

// requestWatch notes whether a request was written completely, or answered,
// which shows that the server had it. It sits under oauth2.Transport, so the
// token refresh, which goes to another server, never counts.
type requestWatch struct {
	base  http.RoundTripper
	wrote atomic.Bool
}

func (w *requestWatch) RoundTrip(req *http.Request) (*http.Response, error) {
	trace := &httptrace.ClientTrace{
		WroteRequest: func(info httptrace.WroteRequestInfo) {
			if info.Err == nil {
				w.wrote.Store(true)
			}
		},
	}
	resp, err := w.base.RoundTrip(req.WithContext(httptrace.WithClientTrace(req.Context(), trace)))
	if resp != nil {
		w.wrote.Store(true)
	}
	return resp, err
}

// UseLocalEndpoint sends every Gmail request of this provider to a stand-in on
// this Mac, for a demo or a test. Only an http or https URL whose host is a
// loopback IP address is accepted: a name could resolve anywhere.
func (g *GmailProvider) UseLocalEndpoint(raw string) error {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return errors.New("mailbox: the Gmail stand-in must be an http URL on this Mac")
	}
	ip := net.ParseIP(u.Hostname())
	if ip == nil || !ip.IsLoopback() {
		return errors.New("mailbox: the Gmail stand-in must use a loopback address such as 127.0.0.1")
	}
	if !strings.HasSuffix(u.Path, "/") {
		u.Path += "/"
	}
	g.endpointOverride = u.String()
	return nil
}
