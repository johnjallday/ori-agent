package beeper

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const infoAnswer = `{"app":{"name":"Beeper","version":"0.0.0"},"server":{"status":"running"},"endpoints":{}}`

// answering starts a stand-in that answers every request with handler, and
// returns a client pointed at it.
func answering(t *testing.T, handler http.HandlerFunc) (*Client, *httptest.Server) {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	return NewClient(targetOf(t, server)), server
}

func targetOf(t *testing.T, server *httptest.Server) Target {
	t.Helper()
	address, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(address.Port())
	if err != nil || port == desktopPort {
		t.Fatalf("stand-in port %q", address.Port())
	}
	return Target{port: port}
}

func TestClient_RefusesEveryOtherAddress(t *testing.T) {
	var dialed []string
	record := func(_ context.Context, _, address string) (net.Conn, error) {
		dialed = append(dialed, address)
		return nil, errors.New("recorded, not dialed")
	}
	others := []string{
		"http://127.0.0.1:23374/v1/info",
		"http://127.0.0.1/v1/info",
		"http://127.0.0.2:23373/v1/info",
		"http://localhost:23373/v1/info", // a name, wherever it resolves
		"http://[::1]:23373/v1/info",
		"http://beeper.test:23373/v1/info",
		"http://192.0.2.7:23373/v1/info",
		"https://127.0.0.1:443/v1/info",
	}
	for _, target := range []Target{{port: desktopPort}, {port: 18373}, {}} {
		dialed = nil
		client := newClient(target, record)
		for _, address := range others {
			resp, err := client.http.Get(address)
			if err == nil {
				_ = resp.Body.Close()
				t.Errorf("%s was answered", address)
			}
		}
		if len(dialed) != 0 {
			t.Errorf("target %q dialed %v", target.Address(), dialed)
		}
	}
	// With the stand-in in use, Beeper Desktop is one of the others.
	client := newClient(Target{port: 18373}, record)
	if resp, err := client.http.Get("http://127.0.0.1:23373/v1/info"); err == nil {
		_ = resp.Body.Close()
		t.Error("Beeper Desktop was answered while the stand-in was in use")
	}
	if len(dialed) != 0 {
		t.Errorf("dialed %v", dialed)
	}
	// The one address does reach the dialer, over IPv4.
	if err := newClient(Target{port: desktopPort}, record).Open(t.Context()); err == nil || len(dialed) != 1 || dialed[0] != "127.0.0.1:23373" {
		t.Errorf("err = %v, dialed %v", err, dialed)
	}
}

func TestClient_ATestNeverDialsBeeperDesktop(t *testing.T) {
	if _, err := dialNetwork(t.Context(), "tcp4", "127.0.0.1:23373"); !errors.Is(err, errRefusedAddress) {
		t.Fatalf("err = %v", err)
	}
	if err := NewClient(Target{port: desktopPort}).Open(t.Context()); !errors.Is(err, ErrClosed) {
		t.Fatalf("err = %v", err)
	}
}

func TestClient_WithNoTargetNothingIsDialed(t *testing.T) {
	client := newClient(Target{}, func(context.Context, string, string) (net.Conn, error) {
		t.Error("dialed")
		return nil, errRefusedAddress
	})
	if err := client.Open(t.Context()); !errors.Is(err, ErrClosed) {
		t.Fatalf("err = %v, want ErrClosed", err)
	}
}

func TestClient_FollowsNoRedirect(t *testing.T) {
	var followed atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		followed.Add(1)
		_, _ = io.WriteString(w, infoAnswer)
	}))
	defer other.Close()
	for _, location := range []string{"/elsewhere", other.URL + "/v1/info"} {
		client, _ := answering(t, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/info" {
				followed.Add(1)
			}
			http.Redirect(w, r, location, http.StatusFound)
		})
		if err := client.Open(t.Context()); !errors.Is(err, ErrUnexpected) {
			t.Errorf("%s: err = %v", location, err)
		}
	}
	if followed.Load() != 0 {
		t.Fatal("a redirect was followed")
	}
}

func TestClient_UsesNoProxy(t *testing.T) {
	var proxied atomic.Int32
	proxy := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { proxied.Add(1) }))
	defer proxy.Close()
	for _, name := range []string{"HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"} {
		t.Setenv(name, proxy.URL)
	}
	client, _ := answering(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, infoAnswer) })
	if err := client.Open(t.Context()); err != nil {
		t.Fatal(err)
	}
	// net/http leaves loopback out of a proxy by itself, so the setting is
	// checked too.
	if transport, ok := client.http.Transport.(*http.Transport); !ok || transport.Proxy != nil {
		t.Error("the transport has a proxy setting")
	}
	if proxied.Load() != 0 {
		t.Fatal("the proxy was asked")
	}
}

func TestClient_Open(t *testing.T) {
	answer := func(status int, header, body string) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			if header != "" {
				w.Header().Set("WWW-Authenticate", header)
			}
			w.WriteHeader(status)
			_, _ = io.WriteString(w, body)
		}
	}
	cases := []struct {
		name    string
		handler http.HandlerFunc
		want    error
	}{
		{"open", answer(200, "", infoAnswer), nil},
		{"asks for a token", answer(401, "", `{"code":"UNAUTHORIZED","message":"token needed"}`), nil},
		{"asks for a bearer token", answer(401, `Bearer realm="beeper"`, ""), nil},
		{"another program's sign-in page", answer(401, `Basic realm="router"`, "<h1>Sign in</h1>"), ErrUnexpected},
		{"another program", answer(200, "", "<h1>It works!</h1>"), ErrUnexpected},
		{"other JSON", answer(200, "", `{"status":"ok"}`), ErrUnexpected},
		{"nothing", answer(200, "", ""), ErrUnexpected},
		{"broken", answer(500, "", infoAnswer), ErrUnexpected},
		{"too much", answer(200, "", `{"app":{},"server":{},"x":"`+strings.Repeat("x", maxAnswerBytes)+`"}`), ErrUnexpected},
		{"hangs up", func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) }, ErrUnexpected},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			client, _ := answering(t, tc.handler)
			if err := client.Open(t.Context()); !errors.Is(err, tc.want) {
				t.Fatalf("err = %v, want %v", err, tc.want)
			}
		})
	}
}

func TestClient_ClosedAndSlow(t *testing.T) {
	client, server := answering(t, func(http.ResponseWriter, *http.Request) {})
	server.Close()
	if err := client.Open(t.Context()); !errors.Is(err, ErrClosed) {
		t.Errorf("closed: err = %v", err)
	}
	release := make(chan struct{})
	defer close(release)
	slow, _ := answering(t, func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	})
	slow.infoTimeout = 50 * time.Millisecond
	if err := slow.Open(t.Context()); !errors.Is(err, ErrSlow) {
		t.Errorf("slow: err = %v", err)
	}
	trickle, _ := answering(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"app":`)
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	})
	trickle.infoTimeout = 50 * time.Millisecond
	if err := trickle.Open(t.Context()); !errors.Is(err, ErrSlow) {
		t.Errorf("half an answer: err = %v", err)
	}
}

func TestClient_ATokenGoesOnlyToItsIssuer(t *testing.T) {
	var got []string
	client, _ := answering(t, func(w http.ResponseWriter, r *http.Request) {
		got = append(got, r.Header.Get("Authorization"))
		if strings.Contains(r.URL.String(), "made-up") {
			t.Error("the token is in the URL")
		}
	})
	send := func(address string) error {
		_, err := client.send(t.Context(), time.Second, request{
			method: http.MethodGet, path: "/v1/accounts", credential: &Credential{Address: address, Token: "made-up-token"},
		})
		return err
	}
	for _, address := range []string{"", "http://127.0.0.1:23373", "http://localhost:1"} {
		if err := send(address); !errors.Is(err, ErrTokenRefused) {
			t.Errorf("%q: err = %v", address, err)
		}
	}
	if len(got) != 0 {
		t.Fatalf("another issuer's token was sent: %d requests", len(got))
	}
	if err := send(client.target.Address()); err != nil || len(got) != 1 || got[0] != "Bearer made-up-token" {
		t.Fatalf("err = %v, requests = %d", err, len(got))
	}
}

func TestCredentialPrintsAsNothing(t *testing.T) {
	credential := Credential{Address: "http://127.0.0.1:1", Token: "made-up-token"}
	for _, format := range []string{"%v", "%+v", "%#v", "%s"} {
		for _, value := range []any{credential, &credential} {
			if printed := fmt.Sprintf(format, value); strings.Contains(printed, "made-up-token") {
				t.Errorf("%s prints the token", format)
			}
		}
	}
}
