package beeper

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"
)

// The ways a request to Beeper can end other than well. None of them carries
// anything Beeper sent, an address or a token, so they are safe to log.
var (
	ErrClosed       = errors.New("beeper: nothing answers")
	ErrSlow         = errors.New("beeper: no answer in time")
	ErrUnexpected   = errors.New("beeper: the answer is not one Ori understands")
	ErrTokenRefused = errors.New("beeper: the token was refused")

	errRefusedAddress = errors.New("beeper: refused an address that is not Beeper's")
)

const (
	maxAnswerBytes = 1 << 20
	// infoTimeout is short because a person waits for "is Beeper open?".
	infoTimeout    = 3 * time.Second
	requestTimeout = 10 * time.Second
)

type dialFunc func(ctx context.Context, network, address string) (net.Conn, error)

// Client talks to Beeper at one address and nowhere else.
type Client struct {
	target         Target
	http           *http.Client
	infoTimeout    time.Duration
	requestTimeout time.Duration
	lookWindow     time.Duration
}

// NewClient returns a client for target.
func NewClient(target Target) *Client {
	return newClient(target, dialNetwork)
}

// dialNetwork is the only place this package opens a connection. A Go test
// never opens one to Beeper Desktop, whatever client it built.
func dialNetwork(ctx context.Context, network, address string) (net.Conn, error) {
	if testing.Testing() && address == (Target{port: desktopPort}).hostPort() {
		return nil, errRefusedAddress
	}
	return (&net.Dialer{Timeout: requestTimeout}).DialContext(ctx, network, address)
}

func newClient(target Target, dial dialFunc) *Client {
	allowed := target.hostPort()
	transport := &http.Transport{
		// No proxy, whatever the environment says.
		Proxy: nil,
		// The address is compared as written, before any name is looked up, so
		// a name that resolves somewhere is refused like any other address.
		DialContext: func(ctx context.Context, _, address string) (net.Conn, error) {
			if target.port == 0 || address != allowed {
				return nil, errRefusedAddress
			}
			return dial(ctx, "tcp4", address)
		},
		DisableKeepAlives:      true,
		DisableCompression:     true,
		MaxResponseHeaderBytes: 64 << 10,
	}
	return &Client{
		target: target,
		http: &http.Client{
			Transport:     transport,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		infoTimeout:    infoTimeout,
		requestTimeout: requestTimeout,
		lookWindow:     lookWindow,
	}
}

// Target is where this client looks.
func (c *Client) Target() Target { return c.target }

// Credential is a token and the address that issued it. It prints as nothing.
type Credential struct {
	Address string
	Token   string
}

// String keeps the token out of anything that prints a Credential.
func (Credential) String() string { return "beeper credential" }

// GoString does the same for %#v.
func (Credential) GoString() string { return "beeper credential" }

type answer struct {
	status int
	header http.Header
	body   []byte
}

func (a answer) ok() bool { return a.status >= 200 && a.status < 300 }

type request struct {
	method      string
	path        string
	contentType string
	body        []byte
	// credential is optional. It goes only to the address that issued it, and
	// only in a header.
	credential *Credential
	// maxBytes is the largest answer taken; maxAnswerBytes when zero.
	maxBytes int64
}

func (c *Client) send(ctx context.Context, timeout time.Duration, r request) (answer, error) {
	if c.target.port == 0 {
		return answer{}, ErrClosed
	}
	if r.credential != nil && (r.credential.Token == "" || r.credential.Address != c.target.Address()) {
		return answer{}, ErrTokenRefused
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, r.method, c.target.Address()+r.path, bytes.NewReader(r.body))
	if err != nil {
		return answer{}, ErrUnexpected
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Ori")
	if r.contentType != "" {
		req.Header.Set("Content-Type", r.contentType)
	}
	if r.credential != nil {
		req.Header.Set("Authorization", "Bearer "+r.credential.Token)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return answer{}, requestError(ctx, err)
	}
	defer func() { _ = resp.Body.Close() }()
	most := r.maxBytes
	if most == 0 {
		most = maxAnswerBytes
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, most+1))
	if err != nil {
		if ctx.Err() != nil {
			return answer{}, ErrSlow
		}
		return answer{}, ErrUnexpected
	}
	if int64(len(data)) > most || (resp.StatusCode >= 300 && resp.StatusCode < 400) {
		return answer{}, ErrUnexpected
	}
	return answer{status: resp.StatusCode, header: resp.Header, body: data}, nil
}

// requestError says what happened without repeating net/http's words, which
// hold the address.
func requestError(ctx context.Context, err error) error {
	var timeout net.Error
	if ctx.Err() != nil || (errors.As(err, &timeout) && timeout.Timeout()) {
		return ErrSlow
	}
	var op *net.OpError
	if (errors.As(err, &op) && op.Op == "dial") || errors.Is(err, errRefusedAddress) {
		return ErrClosed
	}
	return ErrUnexpected
}

// Open reports whether Beeper answers: nil when it does. A refusal for want of
// a token is an answer of Beeper's too: its documentation says every route
// needs one, although GET /v1/info was measured to need none.
func (c *Client) Open(ctx context.Context) error {
	got, err := c.send(ctx, c.infoTimeout, request{method: http.MethodGet, path: "/v1/info"})
	if err != nil {
		return err
	}
	if got.status == http.StatusUnauthorized || got.status == http.StatusForbidden {
		if isRefusal(got) {
			return nil
		}
		return ErrUnexpected
	}
	var info struct {
		App       *struct{} `json:"app"`
		Server    *struct{} `json:"server"`
		Endpoints *struct{} `json:"endpoints"`
	}
	if !got.ok() || json.Unmarshal(got.body, &info) != nil || info.App == nil || (info.Server == nil && info.Endpoints == nil) {
		return ErrUnexpected
	}
	return nil
}

// isRefusal tells Beeper's "no token" from another program's 401 page.
func isRefusal(got answer) bool {
	if strings.HasPrefix(strings.ToLower(got.header.Get("WWW-Authenticate")), "bearer") {
		return true
	}
	var refusal struct {
		Code    any    `json:"code"`
		Error   any    `json:"error"`
		Message string `json:"message"`
	}
	return json.Unmarshal(got.body, &refusal) == nil && (refusal.Code != nil || refusal.Error != nil || refusal.Message != "")
}
