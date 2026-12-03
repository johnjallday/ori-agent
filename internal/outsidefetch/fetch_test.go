package outsidefetch

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// The httptest TLS certificate is issued for example.com, so the fixtures
// declare that host and every dial goes to the test server.
const fixtureHost = "example.com"

func fixtureFetcher(t *testing.T, handler http.Handler) (*Fetcher, *httptest.Server) {
	t.Helper()
	server := httptest.NewTLSServer(handler)
	t.Cleanup(server.Close)
	transport := server.Client().Transport.(*http.Transport).Clone()
	transport.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
	}
	return newFetcher(transport), server
}

func request(url string) Request {
	return Request{PluginID: "demo", Version: "v1", WorkspaceID: "ws-1", Hosts: []string{fixtureHost}, URL: url}
}

func refusalCode(t *testing.T, err error) string {
	t.Helper()
	var refusal *workspacesurface.OperationRefusal
	if !errors.As(err, &refusal) {
		t.Fatalf("error %v is not an OperationRefusal", err)
	}
	code, message, ok := refusal.Public()
	if !ok || message == "" {
		t.Fatalf("refusal %+v is not public", refusal)
	}
	return code
}

func TestFetchReturnsStatusContentTypeAndBody(t *testing.T) {
	fetcher, _ := fixtureFetcher(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusAccepted)
		_, _ = w.Write([]byte(`{"ok":true,"html":"<b>&</b>"}`))
	}))
	response, err := fetcher.Fetch(context.Background(), request("https://example.com/v1/items?id=7#frag"))
	if err != nil {
		t.Fatal(err)
	}
	if response.Status != http.StatusAccepted || response.ContentType != "application/json" || response.Body != `{"ok":true,"html":"<b>&</b>"}` || response.Reused {
		t.Fatalf("response = %+v", response)
	}
	output, err := Encode(response)
	if err != nil || strings.Contains(string(output), `\`+`u003c`) {
		t.Fatalf("output escapes markup: %s (%v)", output, err)
	}
	if err := workspacesurface.ValidateOperationOutput(Operation(), output); err != nil {
		t.Fatalf("output does not match the operation schema: %v", err)
	}
}

// PRD 21: no cookies, nothing that identifies the user, the workspace or the
// computer, and a plain GET with no body.
func TestFetchSendsOnlyAFixedUserAgentAndAccept(t *testing.T) {
	var seen *http.Request
	var body int64
	fetcher, _ := fixtureFetcher(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = r.Clone(context.Background())
		body = r.ContentLength
		http.SetCookie(w, &http.Cookie{Name: "tracker", Value: "1"})
		if r.URL.Path == "/first" {
			http.Redirect(w, r, "/second", http.StatusFound)
			return
		}
		w.Header().Set("Content-Type", "text/plain")
		_, _ = w.Write([]byte("ok"))
	}))
	if _, err := fetcher.Fetch(context.Background(), request("https://example.com/first")); err != nil {
		t.Fatal(err)
	}
	if seen == nil || seen.Method != http.MethodGet || body > 0 || seen.URL.Path != "/second" {
		t.Fatalf("request = %+v", seen)
	}
	for name := range seen.Header {
		switch name {
		case "User-Agent", "Accept", "Accept-Encoding":
		default:
			t.Fatalf("unexpected header %s: %v", name, seen.Header[name])
		}
	}
	if seen.Header.Get("User-Agent") != userAgent || seen.Header.Get("Cookie") != "" || seen.Header.Get("Referer") != "" {
		t.Fatalf("headers = %v", seen.Header)
	}
	// The workspace and plugin never reach the outside service.
	for _, value := range []string{"ws-1", "demo"} {
		if strings.Contains(fmt.Sprint(seen.Header), value) || strings.Contains(seen.URL.String(), value) {
			t.Fatalf("request carries %q: %v %v", value, seen.URL, seen.Header)
		}
	}
}

// PRD 20 and 27: only https on the standard port, only an exact declared host.
func TestFetchRefusesUndeclaredHostsSchemesAndPorts(t *testing.T) {
	var hits atomic.Int32
	fetcher, _ := fixtureFetcher(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1) }))
	for _, url := range []string{
		"https://api.example.com/",         // a subdomain is not the declared host
		"https://xexample.com/",            // nor is a suffix
		"http://example.com/",              // not https
		"https://example.com:8443/",        // not the standard port
		"https://example.com:/",            // empty port
		"https://user@example.com/",        // credentials in the address
		"https://127.0.0.1/",               // an address, not the host
		"//example.com/",                   // not absolute
		"https://example.com/a b",          // a space
		"https://example.com/\xe2\x80\x8b", // a zero-width space (a format character)
		"https://example.com/" + strings.Repeat("a", MaxURLBytes),
	} {
		if _, err := fetcher.Fetch(context.Background(), request(url)); refusalCode(t, err) != CodeHostNotDeclared {
			t.Fatalf("%s: code = %s", url, refusalCode(t, err))
		}
	}
	if hits.Load() != 0 {
		t.Fatalf("a refused request reached the server %d times", hits.Load())
	}
	// Host names are case-insensitive.
	ok, _ := fixtureFetcher(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
	}))
	if _, err := ok.Fetch(context.Background(), request("https://EXAMPLE.com/")); err != nil {
		t.Fatalf("upper-case host refused: %v", err)
	}
}

// PRD 23: the shared policy refuses a declared name that resolves to a
// loopback address, before any connection is made.
func TestFetchRefusesAHostThatResolvesToAPrivateAddress(t *testing.T) {
	fetcher := New()
	_, err := fetcher.Fetch(context.Background(), Request{
		PluginID: "demo", WorkspaceID: "ws-1", Hosts: []string{"localhost"}, URL: "https://localhost/",
	})
	if code := refusalCode(t, err); code != CodeBlockedAddress {
		t.Fatalf("code = %s (%v)", code, err)
	}
}

// PRD 22: at most three redirects, each to a declared host.
func TestFetchRefusesRedirectsOutsideTheDeclaredHostsOrTooMany(t *testing.T) {
	fetcher, _ := fixtureFetcher(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/away":
			http.Redirect(w, r, "https://other.example.org/", http.StatusFound)
		case "/plain":
			http.Redirect(w, r, "http://example.com/", http.StatusFound)
		case "/loop":
			http.Redirect(w, r, "/loop", http.StatusFound)
		default:
			// /hop/3 → /hop/2 → /hop/1 → /hop/0 serves.
			var n int
			if _, err := fmt.Sscanf(r.URL.Path, "/hop/%d", &n); err == nil && n > 0 {
				http.Redirect(w, r, fmt.Sprintf("/hop/%d", n-1), http.StatusFound)
				return
			}
			w.Header().Set("Content-Type", "text/plain")
			_, _ = w.Write([]byte("arrived"))
		}
	}))
	for _, path := range []string{"/away", "/plain", "/loop", "/hop/4"} {
		if _, err := fetcher.Fetch(context.Background(), request("https://example.com"+path)); refusalCode(t, err) != CodeRedirectNotAllowed {
			t.Fatalf("%s: code = %s", path, refusalCode(t, err))
		}
	}
	response, err := fetcher.Fetch(context.Background(), request("https://example.com/hop/3"))
	if err != nil || response.Body != "arrived" {
		t.Fatalf("three redirects: %+v %v", response, err)
	}
}

// PRD 24: 1 MB, text or JSON only.
func TestFetchRefusesLargeAndNonTextResponses(t *testing.T) {
	fetcher, _ := fixtureFetcher(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/declared-large":
			w.Header().Set("Content-Type", "text/plain")
			w.Header().Set("Content-Length", fmt.Sprint(MaxResponseBytes+1))
			_, _ = w.Write(make([]byte, MaxResponseBytes+1))
		case "/streamed-large":
			w.Header().Set("Content-Type", "application/json")
			flusher := w.(http.Flusher)
			chunk := []byte(strings.Repeat("a", 64<<10))
			for written := 0; written <= MaxResponseBytes; written += len(chunk) {
				_, _ = w.Write(chunk)
				flusher.Flush()
			}
		case "/exactly":
			w.Header().Set("Content-Type", "text/plain")
			_, _ = w.Write([]byte(strings.Repeat("a", MaxResponseBytes)))
		case "/image":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write([]byte("png"))
		case "/none":
			w.Header()["Content-Type"] = nil
			_, _ = w.Write([]byte{0x89, 'P', 'N', 'G'})
		case "/latin1":
			w.Header().Set("Content-Type", "text/plain; charset=iso-8859-1")
			_, _ = w.Write([]byte{0xe9, 't', 0xe9})
		case "/problem":
			w.Header().Set("Content-Type", "application/problem+json")
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"title":"missing"}`))
		}
	}))
	cases := map[string]string{
		"/declared-large": CodeTooLarge,
		"/streamed-large": CodeTooLarge,
		"/image":          CodeUnsupportedContent,
		"/none":           CodeUnsupportedContent,
		"/latin1":         CodeUnsupportedContent,
	}
	for path, want := range cases {
		if _, err := fetcher.Fetch(context.Background(), request("https://example.com"+path)); refusalCode(t, err) != want {
			t.Fatalf("%s: code = %s, want %s", path, refusalCode(t, err), want)
		}
	}
	exact, err := fetcher.Fetch(context.Background(), request("https://example.com/exactly"))
	if err != nil || len(exact.Body) != MaxResponseBytes {
		t.Fatalf("a 1 MB body was refused: %v", err)
	}
	if output, err := Encode(exact); err != nil || len(output) > MaxOutputBytes || workspacesurface.ValidateOperationOutput(Operation(), output) != nil {
		t.Fatalf("a 1 MB body does not fit the operation output: %d bytes, %v", len(output), err)
	}
	// A failed status is still an answer: the page sees the status and body.
	problem, err := fetcher.Fetch(context.Background(), request("https://example.com/problem"))
	if err != nil || problem.Status != http.StatusNotFound || problem.ContentType != "application/problem+json" {
		t.Fatalf("problem = %+v %v", problem, err)
	}
}

func TestFetchTimesOutAndNeverRetries(t *testing.T) {
	var hits atomic.Int32
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	fetcher, _ := fixtureFetcher(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.URL.Path == "/slow" {
			select {
			case <-release:
			case <-r.Context().Done():
			}
			return
		}
		w.Header().Set("Content-Type", "text/plain")
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	fetcher.timeout = 150 * time.Millisecond
	if _, err := fetcher.Fetch(context.Background(), request("https://example.com/slow")); refusalCode(t, err) != CodeTimedOut {
		t.Fatalf("code = %s", refusalCode(t, err))
	}
	response, err := fetcher.Fetch(context.Background(), request("https://example.com/unavailable"))
	if err != nil || response.Status != http.StatusServiceUnavailable {
		t.Fatalf("503 = %+v %v", response, err)
	}
	if got := hits.Load(); got != 2 {
		t.Fatalf("server saw %d requests, want 2 (one each, no retries)", got)
	}
}

func TestFetchReportsAnUnreachableHostAsANetworkError(t *testing.T) {
	fetcher, server := fixtureFetcher(t, http.NotFoundHandler())
	server.Close()
	if _, err := fetcher.Fetch(context.Background(), request("https://example.com/")); refusalCode(t, err) != CodeNetworkError {
		t.Fatalf("code = %s", refusalCode(t, err))
	}
}

// PRD 24: 60 outside requests a minute per plugin per workspace.
func TestFetchRateLimitsEachPluginOnEachWorkspace(t *testing.T) {
	fetcher, _ := fixtureFetcher(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
	}))
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	fetcher.now = func() time.Time { return now }
	for i := 0; i < RequestsPerMinute; i++ {
		if _, err := fetcher.Fetch(context.Background(), request("https://example.com/")); err != nil {
			t.Fatalf("request %d: %v", i, err)
		}
	}
	if _, err := fetcher.Fetch(context.Background(), request("https://example.com/")); refusalCode(t, err) != CodeRateLimited {
		t.Fatalf("code = %s", refusalCode(t, err))
	}
	// Another workspace, and another plugin, have their own allowance.
	other := request("https://example.com/")
	other.WorkspaceID = "ws-2"
	if _, err := fetcher.Fetch(context.Background(), other); err != nil {
		t.Fatalf("other workspace: %v", err)
	}
	otherPlugin := request("https://example.com/")
	otherPlugin.PluginID = "another"
	if _, err := fetcher.Fetch(context.Background(), otherPlugin); err != nil {
		t.Fatalf("other plugin: %v", err)
	}
	now = now.Add(61 * time.Second)
	if _, err := fetcher.Fetch(context.Background(), request("https://example.com/")); err != nil {
		t.Fatalf("after a minute: %v", err)
	}
}

// PRD 25: reuse is opt-in, at most an hour, successful responses only.
func TestFetchReusesASuccessfulResponseOnlyWhenAsked(t *testing.T) {
	var hits atomic.Int32
	fetcher, _ := fixtureFetcher(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count := hits.Add(1)
		w.Header().Set("Content-Type", "text/plain")
		if r.URL.Path == "/fails" {
			w.WriteHeader(http.StatusInternalServerError)
		}
		_, _ = fmt.Fprintf(w, "answer %d", count)
	}))
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	fetcher.now = func() time.Time { return now }
	reuse := func(path string, seconds int) Response {
		t.Helper()
		req := request("https://example.com" + path)
		req.ReuseSeconds = seconds
		response, err := fetcher.Fetch(context.Background(), req)
		if err != nil {
			t.Fatal(err)
		}
		return response
	}
	if first := reuse("/data", 300); first.Body != "answer 1" || first.Reused {
		t.Fatalf("first = %+v", first)
	}
	if second := reuse("/data", 300); second.Body != "answer 1" || !second.Reused {
		t.Fatalf("second = %+v", second)
	}
	// No reuse is the default, so this request goes out.
	if plain := reuse("/data", 0); plain.Body != "answer 2" || plain.Reused {
		t.Fatalf("plain = %+v", plain)
	}
	now = now.Add(301 * time.Second)
	if stale := reuse("/data", 300); stale.Reused {
		t.Fatalf("a response older than the window was reused: %+v", stale)
	}
	// Another workspace never sees this workspace's response.
	other := request("https://example.com/data")
	other.WorkspaceID, other.ReuseSeconds = "ws-2", 3600
	if response, _ := fetcher.Fetch(context.Background(), other); response.Reused {
		t.Fatal("a response was reused across workspaces")
	}
	// A failure is never reused.
	reuse("/fails", 300)
	if failed := reuse("/fails", 300); failed.Reused {
		t.Fatal("a failed response was reused")
	}
	// Nothing older than an hour is reused, whatever the page asks.
	reuse("/hour", MaxReuseSeconds)
	now = now.Add(time.Duration(MaxReuseSeconds+1) * time.Second)
	if old := reuse("/hour", MaxReuseSeconds); old.Reused {
		t.Fatal("a response older than an hour was reused")
	}
}

func TestFetchCacheStaysBounded(t *testing.T) {
	fetcher, _ := fixtureFetcher(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
	}))
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	fetcher.now = func() time.Time { now = now.Add(time.Millisecond); return now }
	for i := 0; i < maxCacheEntries+20; i++ {
		fetcher.store(fmt.Sprintf("key-%d", i), "", Response{Status: 200, Body: "x"})
	}
	if len(fetcher.cache) > maxCacheEntries {
		t.Fatalf("cache holds %d entries", len(fetcher.cache))
	}
	if _, kept := fetcher.cache["key-0"]; kept {
		t.Fatal("the oldest entry was not evicted first")
	}
}

func TestValidHostAcceptsOnlyExactPublicNames(t *testing.T) {
	for _, host := range []string{"api.example.com", "date.nager.at", "a-b.c0.io", "xn--bcher-kva.example.com"} {
		if !ValidHost(host) {
			t.Fatalf("%s refused", host)
		}
	}
	for _, host := range []string{
		"", "localhost", "com", "API.example.com", "*.example.com", "example.com:443",
		"https://example.com", "example.com/path", ".example.com", "example.com.",
		"-bad.example.com", "bad-.example.com", "1.2.3.4", "printer.local", "db.internal",
		"router.lan", "box.home", "site.test", "x.invalid", "x.localhost", "b\xc3\xbccher.de",
		"under_score.example.com", strings.Repeat("a", 64) + ".com",
	} {
		if ValidHost(host) {
			t.Fatalf("%q accepted", host)
		}
	}
}

func TestOperationIsAValidReadOnlyHostOperation(t *testing.T) {
	operation := Operation()
	if operation.ID != OperationID || operation.Policy != workspacesurface.PolicyReadOnly || !json.Valid(operation.InputSchema) {
		t.Fatalf("operation = %+v", operation)
	}
	for input, valid := range map[string]bool{
		`{"url":"https://example.com/"}`:                      true,
		`{"url":"https://example.com/","reuse_seconds":60}`:   true,
		`{"url":"https://example.com/","reuse_seconds":-1}`:   false,
		`{"url":"https://example.com/","reuse_seconds":3601}`: false,
		`{"url":""}`: false,
		`{}`:         false,
		`{"url":"https://example.com/","key":"example"}`:    true,
		`{"url":"https://example.com/","key":""}`:           false,
		`{"url":"https://example.com/","key":7}`:            false,
		`{"url":"https://example.com/","workspace_id":"x"}`: false,
		`{"url":"https://example.com/","header":"x"}`:       false,
	} {
		err := workspacesurface.ValidateOperationInput(operation, json.RawMessage(input))
		if (err == nil) != valid {
			t.Fatalf("%s: valid = %v, err = %v", input, valid, err)
		}
	}
}
