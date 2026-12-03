package http

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

const (
	guardFramePrefix = "/api/workspace-surfaces/frames/"
	guardCallback    = "/api/mcp/oauth/callback"
)

type guardRequest struct {
	method string
	path   string
	host   string
	peer   string
	header map[string]string
}

func (g guardRequest) build() *http.Request {
	method := g.method
	if method == "" {
		method = http.MethodGet
	}
	path := g.path
	if path == "" {
		path = "/api/agents"
	}
	r := httptest.NewRequest(method, path, nil)
	r.Host = "localhost:8765"
	if g.host != "" {
		r.Host = g.host
	}
	r.RemoteAddr = "127.0.0.1:50000"
	if g.peer != "" {
		r.RemoteAddr = g.peer
	}
	for name, value := range g.header {
		r.Header.Set(name, value)
	}
	return r
}

func localGuardConfig() RequestGuardConfig {
	return RequestGuardConfig{
		LocalOnly:              true,
		TrustedOrigins:         func() []string { return []string{"http://trusted.example"} },
		SandboxedAssetPrefixes: []string{guardFramePrefix},
		NavigationCallbacks:    []string{guardCallback},
	}
}

func TestRequestGuard_LocalServer(t *testing.T) {
	crossSite := func(extra map[string]string) map[string]string {
		header := map[string]string{"Sec-Fetch-Site": "cross-site"}
		for name, value := range extra {
			header[name] = value
		}
		return header
	}
	cases := []struct {
		name string
		req  guardRequest
		want string // refusal reason; "" passes
	}{
		{name: "client without browser headers", req: guardRequest{method: http.MethodPost}},
		{name: "same-origin page read", req: guardRequest{header: map[string]string{"Sec-Fetch-Site": "same-origin"}}},
		{
			name: "same-origin page write",
			req: guardRequest{method: http.MethodPost, header: map[string]string{
				"Origin": "http://localhost:8765", "Sec-Fetch-Site": "same-origin",
			}},
		},
		{
			name: "same-origin write from a browser without fetch metadata",
			req:  guardRequest{method: http.MethodPost, header: map[string]string{"Origin": "http://localhost:8765"}},
		},
		{
			name: "same-origin on the IPv6 loopback",
			req: guardRequest{method: http.MethodPost, host: "[::1]:8765", peer: "[::1]:50000", header: map[string]string{
				"Origin": "http://[::1]:8765", "Sec-Fetch-Site": "same-origin",
			}},
		},
		{name: "address bar", req: guardRequest{header: map[string]string{"Sec-Fetch-Site": "none", "Sec-Fetch-Mode": "navigate"}}},

		{name: "peer on the network", req: guardRequest{peer: "192.168.1.20:50000"}, want: RefusedRemotePeer},
		{name: "peer unreadable", req: guardRequest{peer: "not-an-address"}, want: RefusedRemotePeer},

		{
			name: "DNS rebinding sends its own hostname",
			req: guardRequest{host: "attacker.example:8765", header: map[string]string{
				"Origin": "http://attacker.example:8765", "Sec-Fetch-Site": "same-origin",
			}},
			want: RefusedHost,
		},
		{name: "LAN address on a local server", req: guardRequest{host: "192.168.1.5:8765"}, want: RefusedHost},
		{name: "empty host", req: guardRequest{host: " "}, want: RefusedHost},

		{
			name: "cross-site form post",
			req: guardRequest{method: http.MethodPost, header: crossSite(map[string]string{
				"Origin": "https://attacker.example", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document",
			})},
			want: RefusedCrossOrigin,
		},
		{
			name: "cross-site post from a browser without fetch metadata",
			req:  guardRequest{method: http.MethodPost, header: map[string]string{"Origin": "https://attacker.example"}},
			want: RefusedCrossOrigin,
		},
		{
			name: "sandboxed or file page posts with a null origin",
			req:  guardRequest{method: http.MethodPost, header: crossSite(map[string]string{"Origin": "null"})},
			want: RefusedCrossOrigin,
		},
		{
			name: "another app on localhost is same-site",
			req: guardRequest{method: http.MethodPost, header: map[string]string{
				"Origin": "http://localhost:3000", "Sec-Fetch-Site": "same-site",
			}},
			want: RefusedCrossOrigin,
		},
		{
			name: "cross-site image or script tag",
			req:  guardRequest{header: crossSite(map[string]string{"Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "image"})},
			want: RefusedCrossOrigin,
		},
		{
			name: "cross-site fetch or WebSocket read",
			req:  guardRequest{header: map[string]string{"Origin": "https://attacker.example"}},
			want: RefusedCrossOrigin,
		},
		{
			name: "cross-site frame of a page",
			req:  guardRequest{path: "/settings", header: crossSite(map[string]string{"Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "iframe"})},
			want: RefusedCrossOrigin,
		},
		{
			name: "cross-site navigation to an API route",
			req:  guardRequest{header: crossSite(map[string]string{"Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document"})},
			want: RefusedCrossOrigin,
		},
		{
			name: "cross-site static asset",
			req:  guardRequest{path: "/js/app.js", header: crossSite(map[string]string{"Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "script"})},
			want: RefusedCrossOrigin,
		},

		{
			name: "link from another site to a page",
			req:  guardRequest{path: "/settings", header: crossSite(map[string]string{"Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document"})},
		},
		{
			name: "identity provider redirects to the OAuth callback",
			req:  guardRequest{path: guardCallback, header: crossSite(map[string]string{"Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document"})},
		},
		{
			name: "OAuth callback is not open to a cross-site fetch",
			req:  guardRequest{path: guardCallback, header: crossSite(map[string]string{"Sec-Fetch-Mode": "cors", "Origin": "https://attacker.example"})},
			want: RefusedCrossOrigin,
		},
		{
			name: "sandboxed frame loads its module script",
			req:  guardRequest{path: guardFramePrefix + "token/v1/app.js", header: crossSite(map[string]string{"Origin": "null", "Sec-Fetch-Mode": "cors"})},
		},
		{
			name: "sandboxed frame path still needs a known host",
			req:  guardRequest{path: guardFramePrefix + "token/v1/app.js", host: "attacker.example"},
			want: RefusedHost,
		},
		{
			name: "sandboxed frame path is read-only",
			req:  guardRequest{method: http.MethodPost, path: guardFramePrefix + "token/v1/app.js", header: crossSite(map[string]string{"Origin": "null"})},
			want: RefusedCrossOrigin,
		},
		{
			name: "trusted origin writes",
			req:  guardRequest{method: http.MethodPost, header: crossSite(map[string]string{"Origin": "http://trusted.example"})},
		},
		{
			name: "trusted origin preflight",
			req:  guardRequest{method: http.MethodOptions, header: crossSite(map[string]string{"Origin": "http://trusted.example"})},
		},
		{
			name: "untrusted preflight",
			req:  guardRequest{method: http.MethodOptions, header: crossSite(map[string]string{"Origin": "https://attacker.example"})},
			want: RefusedCrossOrigin,
		},
	}
	guard := newRequestGuard(localGuardConfig())
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := guard.refusal(tc.req.build()); got != tc.want {
				t.Fatalf("refusal = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestRequestGuard_TwoOriginHeadersAreRefused(t *testing.T) {
	r := guardRequest{method: http.MethodPost}.build()
	r.Header.Add("Origin", "http://localhost:8765")
	r.Header.Add("Origin", "https://attacker.example")
	if got := newRequestGuard(localGuardConfig()).refusal(r); got != RefusedCrossOrigin {
		t.Fatalf("refusal = %q, want %q", got, RefusedCrossOrigin)
	}
}

func TestRequestGuard_NetworkServer(t *testing.T) {
	config := localGuardConfig()
	config.LocalOnly = false
	config.Hosts = []string{"Studio-Mac.local", "ori.example.net:443"}
	guard := newRequestGuard(config)
	cases := []struct {
		name string
		req  guardRequest
		want string
	}{
		{name: "LAN address from a LAN peer", req: guardRequest{host: "192.168.1.5:8765", peer: "192.168.1.20:50000"}},
		{name: "IPv6 address", req: guardRequest{host: "[fd00::5]:8765", peer: "[fd00::20]:50000"}},
		{name: "machine name, any case", req: guardRequest{host: "studio-mac.local:8765", peer: "192.168.1.20:50000"}},
		{name: "listed proxy name", req: guardRequest{host: "ori.example.net", peer: "192.168.1.20:50000"}},
		{name: "loopback still works", req: guardRequest{}},
		{
			name: "same-origin write on the LAN address",
			req: guardRequest{method: http.MethodPost, host: "192.168.1.5:8765", peer: "192.168.1.20:50000", header: map[string]string{
				"Origin": "http://192.168.1.5:8765", "Sec-Fetch-Site": "same-origin",
			}},
		},
		{
			name: "rebinding hostname",
			req:  guardRequest{host: "attacker.example:8765", peer: "192.168.1.20:50000"},
			want: RefusedHost,
		},
		{
			name: "page on another LAN device",
			req: guardRequest{method: http.MethodPost, host: "192.168.1.5:8765", peer: "192.168.1.20:50000", header: map[string]string{
				"Origin": "http://192.168.1.1", "Sec-Fetch-Site": "cross-site",
			}},
			want: RefusedCrossOrigin,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := guard.refusal(tc.req.build()); got != tc.want {
				t.Fatalf("refusal = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestRequestGuard_NoTrustedOriginsConfigured(t *testing.T) {
	guard := newRequestGuard(RequestGuardConfig{LocalOnly: true})
	r := guardRequest{method: http.MethodPost, header: map[string]string{"Origin": "http://trusted.example"}}.build()
	if got := guard.refusal(r); got != RefusedCrossOrigin {
		t.Fatalf("refusal = %q, want %q", got, RefusedCrossOrigin)
	}
}

func TestRequestGuard_RefusalNeverReachesTheHandler(t *testing.T) {
	reached := false
	handler := RequestGuard(localGuardConfig())(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		reached = true
	}))
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, guardRequest{method: http.MethodPost, header: map[string]string{
		"Origin": "https://attacker.example", "Sec-Fetch-Site": "cross-site",
	}}.build())

	if reached {
		t.Fatal("a refused request reached the handler")
	}
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", rec.Code)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	if got := rec.Header().Get(RefusedHeader); got != RefusedCrossOrigin {
		t.Fatalf("%s = %q, want %q", RefusedHeader, got, RefusedCrossOrigin)
	}
	var body struct {
		Code    string            `json:"code"`
		Message string            `json:"message"`
		Details map[string]string `json:"details"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("refusal body is not JSON: %v", err)
	}
	if body.Code != ErrCodeRequestRefused || body.Details["reason"] != RefusedCrossOrigin || body.Message == "" {
		t.Fatalf("refusal body = %+v", body)
	}

	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, guardRequest{}.build())
	if !reached || rec.Code != http.StatusOK {
		t.Fatalf("an allowed request did not reach the handler (reached=%v, status=%d)", reached, rec.Code)
	}
}
