package server

import (
	"net"
	"net/http"
	"net/netip"
	"os"
	"strings"

	"github.com/johnjallday/ori-agent/internal/beeperhttp"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/observe"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// allowedHostsEnv lists extra hostnames a listening server answers to, comma
// or space separated: the public name of a reverse proxy or tunnel in front of
// Ori. Loopback names always work and need no entry.
const allowedHostsEnv = "ORI_ALLOWED_HOSTS"

// workspaceSurfaceFramePrefix is where plugin surface and dashboard documents
// are served. They load inside an opaque-origin sandboxed frame, so the browser
// sends their subresource requests as cross-site with Origin "null"; the frame
// token in the path is what authorizes them. Keep it equal to the FrameAsset
// route in internal/workspacesurfacehttp.
const workspaceSurfaceFramePrefix = "/api/workspace-surfaces/frames/"

// oauthCallbackPaths are the API routes an identity provider redirects the
// browser back to. They are the only API paths another site may navigate to.
// A new OAuth redirect target must be added here, or the provider's redirect
// is refused with request_refused.
var oauthCallbackPaths = []string{
	"/api/connections/google/callback",
	beeperhttp.CallbackPath,
	"/api/mcp/oauth/callback",
	"/api/vault/email-oauth/callback",
}

// listenerHandler is Handler behind the request guard: what a real socket
// serves. addr is the address the server is meant to listen on, which decides
// whether it answers this computer only or the network.
func (s *Server) listenerHandler(addr string) http.Handler {
	local := listensLocally(addr)
	config := orihttp.RequestGuardConfig{
		LocalOnly:              local,
		Hosts:                  guardHostNames(local),
		TrustedOrigins:         s.trustedOrigins,
		SandboxedAssetPrefixes: []string{workspaceSurfaceFramePrefix, "/workspace-surface-assets/"},
		SandboxedPostPath:      workspaceRecordPath,
		NavigationCallbacks:    oauthCallbackPaths,
	}
	handler := s.Handler()
	ordinary := orihttp.RequestGuard(config)(handler)
	// Never add an extension to the general CORS or API allowlist. Each one is
	// trusted on its own socket only, and never on the other's.
	extension := func(origin string) http.Handler {
		only := config
		only.TrustedOrigins = func() []string { return []string{origin} }
		return orihttp.RequestGuard(only)(handler)
	}
	observeChrome := extension(observe.ChromeOrigin)
	downloadsChrome := extension(workspace.DownloadsChromeOrigin)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case observe.ChromeRequest(r):
			observeChrome.ServeHTTP(w, r)
		case workspace.DownloadsChromeRequest(r):
			downloadsChrome.ServeHTTP(w, r)
		default:
			ordinary.ServeHTTP(w, r)
		}
	})
}

func (s *Server) trustedOrigins() []string {
	if s == nil || s.Core == nil || s.Core.ConfigManager == nil {
		return nil
	}
	return s.Core.ConfigManager.GetAllowedOrigins()
}

// listensLocally reports whether addr names a loopback address. An empty or
// unspecified host (":8765", "0.0.0.0:8765") is a network listener.
func listensLocally(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	if strings.EqualFold(host, "localhost") {
		return true
	}
	parsed, err := netip.ParseAddr(host)
	return err == nil && parsed.Unmap().IsLoopback()
}

// guardHostNames returns the hostnames accepted beyond the loopback names: the
// operator's list, and on a network listener this machine's own names.
func guardHostNames(local bool) []string {
	names := strings.FieldsFunc(os.Getenv(allowedHostsEnv), func(r rune) bool {
		return r == ',' || r == ' ' || r == '\t' || r == '\n'
	})
	if local {
		return names
	}
	hostname, err := os.Hostname()
	if err != nil || hostname == "" {
		return names
	}
	names = append(names, hostname)
	if label, _, _ := strings.Cut(hostname, "."); label != "" {
		names = append(names, label, label+".local")
	}
	return names
}
