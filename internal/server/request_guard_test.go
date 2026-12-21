package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/observe"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func guardTestRequest(method, path, host, peer string, header map[string]string) *http.Request {
	r := httptest.NewRequest(method, path, nil)
	r.Host = host
	r.RemoteAddr = peer
	for name, value := range header {
		r.Header.Set(name, value)
	}
	return r
}

// refusedBy reports the request guard's reason, or "" when the response came
// from somewhere else (a route, the mux, another middleware).
func refusedBy(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	if rec.Code != http.StatusForbidden {
		return ""
	}
	var body struct {
		Code    string            `json:"code"`
		Details map[string]string `json:"details"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body.Code != orihttp.ErrCodeRequestRefused {
		return ""
	}
	return body.Details["reason"]
}

func TestHTTPServer_LocalAddressAnswersOnlyThisComputersOwnPages(t *testing.T) {
	handler := newRoutesTestServer(t).HTTPServer("127.0.0.1:8765").Handler
	const local, loopback = "localhost:8765", "127.0.0.1:50000"

	cases := []struct {
		name string
		req  *http.Request
		want string
	}{
		{name: "local client", req: guardTestRequest(http.MethodGet, "/health", local, loopback, nil)},
		{
			name: "the app's own page",
			req:  guardTestRequest(http.MethodGet, "/health", local, loopback, map[string]string{"Sec-Fetch-Site": "same-origin"}),
		},
		{
			name: "another machine",
			req:  guardTestRequest(http.MethodGet, "/health", local, "192.168.1.20:50000", nil),
			want: orihttp.RefusedRemotePeer,
		},
		{
			name: "DNS rebinding",
			req:  guardTestRequest(http.MethodGet, "/health", "attacker.example:8765", loopback, nil),
			want: orihttp.RefusedHost,
		},
		{
			name: "another site posts to the API",
			req: guardTestRequest(http.MethodPost, "/api/settings", local, loopback, map[string]string{
				"Origin": "https://attacker.example", "Sec-Fetch-Site": "cross-site", "Content-Type": "text/plain",
			}),
			want: orihttp.RefusedCrossOrigin,
		},
		{
			name: "another site embeds an API read",
			req: guardTestRequest(http.MethodGet, "/api/agents", local, loopback, map[string]string{
				"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "script",
			}),
			want: orihttp.RefusedCrossOrigin,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, tc.req)
			if got := refusedBy(t, rec); got != tc.want {
				t.Fatalf("refusal = %q, want %q (status %d, body %s)", got, tc.want, rec.Code, rec.Body.String())
			}
			if tc.want == "" && rec.Code != http.StatusOK {
				t.Fatalf("allowed request got status %d: %s", rec.Code, rec.Body.String())
			}
		})
	}
}

func TestObserveExtensionOriginOnlyReachesExactUpgrade(t *testing.T) {
	handler := newRoutesTestServer(t).HTTPServer("127.0.0.1:8765").Handler
	for _, path := range []string{observe.ChromePath, observe.ChromePath + "?other", "/api/observe", "/api/vault/status"} {
		r := guardTestRequest("GET", path, "127.0.0.1:8765", "127.0.0.1:50000", map[string]string{"Origin": observe.ChromeOrigin, "Sec-Fetch-Site": "cross-site", "Connection": "Upgrade", "Upgrade": "websocket"})
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, r)
		if (refusedBy(t, rec) == orihttp.RefusedCrossOrigin) != (path != observe.ChromePath) {
			t.Error(path, rec.Code)
		}
	}
}

// Downloads for Ori reaches its own socket and nothing else: not Observe's, not
// the Mailroom's controls, not a query on its own path. Observe reaches none
// of Downloads'.
func TestDownloadsExtensionOriginOnlyReachesItsOwnUpgrade(t *testing.T) {
	handler := newRoutesTestServer(t).HTTPServer("127.0.0.1:8765").Handler
	upgrade := func(path, origin string) string {
		r := guardTestRequest("GET", path, "127.0.0.1:8765", "127.0.0.1:50000", map[string]string{"Origin": origin, "Sec-Fetch-Site": "cross-site", "Connection": "Upgrade", "Upgrade": "websocket"})
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, r)
		return refusedBy(t, rec)
	}
	for _, path := range []string{workspace.DownloadsChromePath, workspace.DownloadsChromePath + "?other", observe.ChromePath, "/api/downloads/browser", "/api/downloads/help", "/api/observe"} {
		if refused := upgrade(path, workspace.DownloadsChromeOrigin) == orihttp.RefusedCrossOrigin; refused != (path != workspace.DownloadsChromePath) {
			t.Errorf("Downloads for Ori at %s: refused %v", path, refused)
		}
	}
	if upgrade(workspace.DownloadsChromePath, observe.ChromeOrigin) != orihttp.RefusedCrossOrigin {
		t.Error("Observe reached the Downloads socket")
	}
}

func TestHTTPServer_NetworkAddressAnswersTheMachinesOwnAddress(t *testing.T) {
	handler := newRoutesTestServer(t).HTTPServer(":8765").Handler

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, guardTestRequest(http.MethodGet, "/health", "192.168.1.5:8765", "192.168.1.20:50000", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("LAN request to a network listener got status %d: %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, guardTestRequest(http.MethodGet, "/health", "attacker.example:8765", "192.168.1.20:50000", nil))
	if got := refusedBy(t, rec); got != orihttp.RefusedHost {
		t.Fatalf("rebinding hostname on a network listener: refusal = %q, want %q", got, orihttp.RefusedHost)
	}
}

// The guard's exemptions are path strings; these keep them equal to the routes
// they stand for, so renaming a route cannot silently break OAuth or plugin
// surfaces in the browser.
func TestRequestGuardExemptionsNameRegisteredRoutes(t *testing.T) {
	mux := http.NewServeMux()
	registerRoutes(mux, newRoutesTestServer(t))

	paths := append([]string{workspaceSurfaceFramePrefix + "frame-token/asset-version/index.html"}, oauthCallbackPaths...)
	for _, path := range paths {
		_, pattern := mux.Handler(httptest.NewRequest(http.MethodGet, path, nil))
		if pattern == "" || pattern == "/" || !strings.Contains(pattern, "/api/") {
			t.Errorf("%s is exempt in the request guard but no API route serves it (matched %q)", path, pattern)
		}
	}
}

func TestListensLocally(t *testing.T) {
	cases := map[string]bool{
		"127.0.0.1:8765":   true,
		"[::1]:8765":       true,
		"localhost:8765":   true,
		":8765":            false,
		"0.0.0.0:8765":     false,
		"[::]:8765":        false,
		"192.168.1.5:8765": false,
		"8765":             false,
	}
	for addr, want := range cases {
		if got := listensLocally(addr); got != want {
			t.Errorf("listensLocally(%q) = %v, want %v", addr, got, want)
		}
	}
}

func TestGuardHostNames_ReadsTheOperatorsList(t *testing.T) {
	t.Setenv(allowedHostsEnv, "ori.example.net, studio.tailnet.ts.net  proxy.internal")
	got := guardHostNames(true)
	want := []string{"ori.example.net", "studio.tailnet.ts.net", "proxy.internal"}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("guardHostNames(true) = %v, want %v", got, want)
	}
	if network := guardHostNames(false); len(network) < len(want) {
		t.Fatalf("a network listener dropped the operator's list: %v", network)
	}
}
