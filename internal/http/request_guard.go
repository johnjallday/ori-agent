package http

import (
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"

	"github.com/johnjallday/ori-agent/internal/logger"
)

// ErrCodeRequestRefused is the code of every response the request guard writes.
const ErrCodeRequestRefused = "request_refused"

// RefusedHeader carries the refusal reason on every response the guard writes.
const RefusedHeader = "X-Ori-Request-Refused"

// Reasons the request guard gives, in the response details and in the log.
const (
	RefusedRemotePeer  = "remote_peer"
	RefusedHost        = "host"
	RefusedCrossOrigin = "cross_origin"
)

// RequestGuardConfig says who may send requests to a listening Ori server.
type RequestGuardConfig struct {
	// LocalOnly is true when the server is meant for this computer alone. The
	// guard then refuses every peer that is not a loopback address, whatever
	// the socket was bound to, and accepts only loopback names as Host. When
	// false, the server was started for the network and any IP literal is an
	// acceptable Host as well.
	LocalOnly bool
	// Hosts are further hostnames (no port) accepted in the Host header: the
	// machine's own names on a network listener, and the names an operator
	// lists for a reverse proxy.
	Hosts []string
	// TrustedOrigins returns the origins allowed to call Ori from another
	// site, which is the CORS allowlist. It is read on every request so a
	// settings change applies at once. Nil trusts none.
	TrustedOrigins func() []string
	// SandboxedAssetPrefixes are path prefixes whose GET and HEAD responses
	// are loaded from inside an opaque-origin sandboxed frame. Those requests
	// are cross-site by construction (the frame's origin is "null"), so the
	// cross-origin rule cannot apply to them. Host and peer rules still do.
	SandboxedAssetPrefixes []string
	// SandboxedPostPath must name a dedicated, proof-authenticated route.
	// Opaque frames cannot present a same-origin header. Only credential-free
	// POSTs to this exact path may reach the proof verifier. Empty disables it.
	SandboxedPostPath string
	// NavigationCallbacks are the exact API paths another site may send the
	// browser to with a top-level navigation: OAuth redirect targets.
	NavigationCallbacks []string
}

// RequestGuard returns middleware that refuses requests a web page on another
// site could make Ori's browser-facing server carry out.
//
// Ori has no login: whoever reaches the port acts as the user. The browser is
// therefore the attacker's way in, and three rules close it:
//
//  1. Peer. A local-only server answers loopback peers only.
//  2. Host. The Host header must name this server. A DNS-rebinding page
//     reaches 127.0.0.1 under its own hostname, and that hostname is what it
//     sends, so an unknown Host is refused before any route runs.
//  3. Origin. A request the browser marks as coming from another origin
//     (an Origin header that is not this server's, or Sec-Fetch-Site other
//     than same-origin/none) is refused, unless that origin is trusted. The
//     one thing another site may still do is navigate the browser to a page:
//     a top-level GET outside /api, or to a listed OAuth callback.
//
// Clients that send neither Origin nor Sec-Fetch-Site (curl, scripts, the menu
// bar app, MCP servers) are not browsers and pass rule 3 unchanged. Handlers
// with stricter needs keep their own checks; this is the floor under all of
// them.
func RequestGuard(config RequestGuardConfig) func(http.Handler) http.Handler {
	guard := newRequestGuard(config)
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if reason := guard.refusal(r); reason != "" {
				guard.refuse(w, r, reason)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

type requestGuard struct {
	localOnly      bool
	hosts          map[string]struct{}
	trustedOrigins func() []string
	assetPrefixes  []string
	sandboxedPost  string
	callbacks      map[string]struct{}
}

func newRequestGuard(config RequestGuardConfig) *requestGuard {
	guard := &requestGuard{
		localOnly:      config.LocalOnly,
		hosts:          map[string]struct{}{"localhost": {}, "127.0.0.1": {}, "::1": {}},
		trustedOrigins: config.TrustedOrigins,
		sandboxedPost:  config.SandboxedPostPath,
		callbacks:      make(map[string]struct{}, len(config.NavigationCallbacks)),
	}
	for _, host := range config.Hosts {
		if host = normalizeHostname(host); host != "" {
			guard.hosts[host] = struct{}{}
		}
	}
	for _, prefix := range config.SandboxedAssetPrefixes {
		if prefix != "" {
			guard.assetPrefixes = append(guard.assetPrefixes, prefix)
		}
	}
	for _, path := range config.NavigationCallbacks {
		guard.callbacks[path] = struct{}{}
	}
	return guard
}

// refusal returns why the request is refused, or "" when it may proceed.
func (g *requestGuard) refusal(r *http.Request) string {
	if g.localOnly && !loopbackPeer(r.RemoteAddr) {
		return RefusedRemotePeer
	}
	if !g.hostAllowed(r.Host) {
		return RefusedHost
	}
	read := r.Method == http.MethodGet || r.Method == http.MethodHead
	if read && g.sandboxedAsset(r.URL.Path) {
		return ""
	}
	if g.sandboxedPost != "" && r.Method == http.MethodPost && r.URL.RequestURI() == g.sandboxedPost &&
		len(r.Header.Values("Origin")) == 1 && r.Header.Get("Origin") == "null" && r.Header.Get("Sec-Fetch-Mode") == "cors" &&
		r.Header.Get("Cookie") == "" && r.Header.Get("Authorization") == "" && loopbackPeer(r.RemoteAddr) {
		return ""
	}
	if !g.fromAnotherOrigin(r) {
		return ""
	}
	if read && topLevelNavigation(r) && (!apiPath(r.URL.Path) || g.callback(r.URL.Path)) {
		return ""
	}
	return RefusedCrossOrigin
}

func (g *requestGuard) hostAllowed(hostport string) bool {
	host := normalizeHostname(hostport)
	if host == "" {
		return false
	}
	if _, ok := g.hosts[host]; ok {
		return true
	}
	if g.localOnly {
		return false
	}
	// A rebinding page can only send a hostname it controls. An IP literal is
	// the address the browser really connected to, so on a network listener it
	// names this server.
	_, err := netip.ParseAddr(host)
	return err == nil
}

// fromAnotherOrigin reports whether the browser marked the request as made by
// a page on a different origin that is not on the trusted list.
func (g *requestGuard) fromAnotherOrigin(r *http.Request) bool {
	origins := r.Header.Values("Origin")
	if len(origins) > 1 {
		return true
	}
	origin := ""
	if len(origins) == 1 {
		origin = strings.TrimSpace(origins[0])
	}
	trusted := origin != "" && g.trusted(origin)
	if origin != "" && !trusted && !sameOrigin(origin, r.Host) {
		return true
	}
	switch r.Header.Get("Sec-Fetch-Site") {
	case "", "same-origin", "none":
		return false
	default:
		// "cross-site", and "same-site" too: another port on localhost is the
		// same site and a different application.
		return !trusted
	}
}

func (g *requestGuard) trusted(origin string) bool {
	if g.trustedOrigins == nil {
		return false
	}
	for _, allowed := range g.trustedOrigins() {
		if origin == allowed {
			return true
		}
	}
	return false
}

func (g *requestGuard) sandboxedAsset(path string) bool {
	for _, prefix := range g.assetPrefixes {
		if strings.HasPrefix(path, prefix) {
			return true
		}
	}
	return false
}

func (g *requestGuard) callback(path string) bool {
	_, ok := g.callbacks[path]
	return ok
}

func (g *requestGuard) refuse(w http.ResponseWriter, r *http.Request, reason string) {
	logger.Warn("Refused a request at the request guard", logger.Fields{
		"reason":     reason,
		"method":     r.Method,
		"path":       logPath(r.URL.Path),
		"host":       clipHeader(r.Host),
		"origin":     clipHeader(r.Header.Get("Origin")),
		"fetch_site": clipHeader(r.Header.Get("Sec-Fetch-Site")),
	})
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	// The reason is also a header, for clients and tools that read headers
	// and never parse the body.
	w.Header().Set(RefusedHeader, reason)
	_ = RespondAPIError(w, http.StatusForbidden,
		NewAPIError(ErrCodeRequestRefused, refusalMessage(reason)).
			WithDetails(map[string]string{"reason": reason}))
}

func refusalMessage(reason string) string {
	switch reason {
	case RefusedRemotePeer:
		return "Ori only answers requests from this computer."
	case RefusedHost:
		return "Ori does not answer at this address. Open it at its localhost address, or list this hostname in ORI_ALLOWED_HOSTS."
	default:
		return "Ori refused a request that came from another site."
	}
}

// sameOrigin compares the Origin header's host and port with the Host header.
// The scheme is left out on purpose: behind a TLS-terminating proxy the page is
// https while this server sees plain http.
func sameOrigin(origin, host string) bool {
	parsed, err := url.Parse(origin)
	return err == nil && parsed.Host != "" && strings.EqualFold(parsed.Host, host)
}

// topLevelNavigation reports whether the browser is loading the URL as the
// page in a tab, not as a frame, image, script or fetch.
func topLevelNavigation(r *http.Request) bool {
	if r.Header.Get("Sec-Fetch-Mode") != "navigate" {
		return false
	}
	dest := r.Header.Get("Sec-Fetch-Dest")
	return dest == "" || dest == "document"
}

func apiPath(path string) bool {
	return path == "/api" || strings.HasPrefix(path, "/api/")
}

func loopbackPeer(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		return false
	}
	addr, err := netip.ParseAddr(host)
	return err == nil && addr.Unmap().IsLoopback()
}

// normalizeHostname reduces a Host header or configured name to a lowercase
// hostname with no port and no IPv6 brackets.
func normalizeHostname(hostport string) string {
	host := strings.TrimSpace(hostport)
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	return strings.ToLower(strings.Trim(host, "[]"))
}

func clipHeader(value string) string {
	const limit = 200
	if len(value) > limit {
		return value[:limit]
	}
	return value
}
