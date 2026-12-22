package server

import (
	"net/http"
	"os"
	"strings"

	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/settingsreset"
)

func enterResetRuntime(lease *resetstate.Lease, gate *resetstate.WorkGate) (func(), error) {
	if lease == nil {
		return gate.Enter() // Alternate host: never advertised as reset-ready.
	}
	cwd, err := os.Getwd()
	if err != nil {
		return nil, err
	}
	return lease.EnterRuntime(cwd, os.Getenv("ORI_DATA_DIR"))
}

// resetStreamPatterns are the exact read-only SSE routes whose handlers stay
// tracked but do not block a reset fence. Keep these aligned with registrations
// in server/routes.go, workspace/routes.go, fileshttp/routes.go, and
// mapactivityhttp/handlers.go; method-less production registrations are still
// deliberately classified as GET-only here.
var resetStreamPatterns = []string{
	"GET /api/observe/changes",                    // registerSettingsRoutes
	"GET /api/orchestration/workflow/stream",      // registerOrchestrationRoutes
	"GET /api/orchestration/progress/stream",      // registerOrchestrationRoutes
	"GET /api/orchestration/notifications/stream", // registerOrchestrationRoutes
	"GET /api/workspaces/{workspaceID}/events",    // workspace.RegisterRoutes
	"GET /api/sessions/{id}/files/events",         // fileshttp.RegisterRoutes
	"GET /api/workspace-map/activity/stream",      // mapactivityhttp.Handler.Register
}

func newResetStreamMux() *http.ServeMux {
	mux := http.NewServeMux()
	for _, pattern := range resetStreamPatterns {
		mux.HandleFunc(pattern, func(http.ResponseWriter, *http.Request) {})
	}
	return mux
}

func writeResetPending(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusServiceUnavailable)
	_, _ = w.Write([]byte(`{"error":"reset_pending","message":"Ordinary work is paused. Recover the reset operation and fully relaunch Ori when instructed."}`))
}

// Only top-level browser navigations get an HTML handoff. In particular, an
// API URL remains an API even when opened from the address bar.
func isResetPageNavigation(r *http.Request) bool {
	if r.Method != http.MethodGet || r.Header.Get("Sec-Fetch-Mode") != "navigate" || r.Header.Get("Sec-Fetch-Dest") != "document" {
		return false
	}
	for _, namespace := range []string{
		"/api", "/health", "/ws", "/reset", "/js", "/css", "/icons", "/fonts", "/characters", "/avatars",
		"/styles.css", "/favicon.svg", "/favicon.ico", "/chat-area.html",
	} {
		if r.URL.Path == namespace || strings.HasPrefix(r.URL.Path, namespace+"/") {
			return false
		}
	}
	return true
}

// resetAdmissionMiddleware counts ordinary HTTP operations through their last
// handler write. It leaves the reset control mux outside admission so executing
// a reset doesn't count itself as active work and recovery remains readable.
// Classified read-only event streams use revocable stream permits: they do not
// block a fence, but remain tracked until fence cancellation unwinds the handler.
// Detached handler work must register its own permit before returning.
//
// This is deliberately NOT a lifecycle capability. Background timers, event
// callbacks, shell writers and external processes require independent coverage.
// While fenced, ordinary page handlers also stay closed. Navigations can only
// redirect to the dedicated, read-only status page.
func (s *Server) resetAdmissionMiddleware(next http.Handler) http.Handler {
	control := http.NewServeMux()
	if s.Handlers != nil && s.Handlers.Reset != nil {
		registerResetRoutes(control, s)
	}
	streams := newResetStreamMux()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, pattern := control.Handler(r); pattern != "" {
			// Dispatch only to the small control mux, never a path-prefix bypass
			// into the ordinary mux (which could grow new mutating reset routes).
			control.ServeHTTP(w, r)
			return
		}
		if r.Method == http.MethodGet {
			if _, pattern := streams.Handler(r); pattern != "" {
				streamCtx, release, err := s.resetWork.EnterStream(r.Context())
				if err != nil {
					writeResetPending(w)
					return
				}
				defer release()
				next.ServeHTTP(w, r.WithContext(streamCtx))
				return
			}
		}
		enter := s.resetWork.Enter
		if r.Method == http.MethodGet || r.Method == http.MethodHead || r.URL.Path == "/api/heading-out/review" || r.URL.Path == chatScanPath {
			enter = s.resetWork.EnterReadRequest
		}
		release, err := enter()
		if err != nil {
			if s.Handlers != nil && s.Handlers.Reset != nil && isResetPageNavigation(r) {
				w.Header().Set("Cache-Control", "no-store")
				http.Redirect(w, r, settingsreset.ResetStatusPath, http.StatusSeeOther)
			} else {
				writeResetPending(w)
			}
			return
		}
		defer release()
		next.ServeHTTP(w, r)
	})
}
