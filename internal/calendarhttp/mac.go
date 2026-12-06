// Calendars on this Mac: the built-in connector backed by the helper inside the
// Mac app (internal/maccalendar). Everything the setup flow and the gateway do
// differently for it lives here; the rest of the package treats it as one more
// connector with a known mapping.
//
// Two things set it apart from a remote connector:
//
//   - Its "signed in" state is the macOS calendar permission. That state enters
//     the one setup-state derivation through connectorStatus, exactly where a
//     remote connector's OAuth state does (macConnectorStatus).
//   - Asking for the permission is a host action on a person's click
//     (MacAccess). The helper's MCP tools, which any binding can reach, cannot
//     ask, so no agent can put the macOS dialog on screen.
package calendarhttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"runtime"
	"strings"
	"time"

	sdkmcp "github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/johnjallday/ori-agent/internal/calendar"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/maccalendar"
	"github.com/johnjallday/ori-agent/internal/mcp"
	"github.com/johnjallday/ori-agent/internal/platform"
)

// MacCalendarHost finds and runs the helper (maccalendar.Host in production, a
// fake in tests).
type MacCalendarHost interface {
	// Locate finds the helper or a named stand-in. It never runs anything.
	Locate() maccalendar.Location
	// Status reads the permission state without causing a dialog.
	Status(ctx context.Context) (maccalendar.Status, error)
	// RequestAccess asks macOS for full access, showing its dialog when the
	// state is "not asked", and waits for the answer.
	RequestAccess(ctx context.Context) (maccalendar.Status, error)
}

const (
	// connectorKindMac marks the Calendars on this Mac connector in setup
	// responses, so the page can say "allow access" rather than "sign in".
	connectorKindMac = "mac"
	// macAccessUnavailable is the access the page sees when the helper is
	// missing, crashed or did not answer in time: temporarily unavailable,
	// with a retry, never an empty calendar.
	macAccessUnavailable = "unavailable"
	// macStatusBudget bounds one permission check made while deriving setup
	// state.
	macStatusBudget = 12 * time.Second
	// macPrivacyCalendarsURL opens System Settings at Privacy & Security ›
	// Calendars, the only place a refused permission can be switched back on.
	macPrivacyCalendarsURL = "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars"
)

// SetMacCalendars gives the handler the helper. Without it, Calendars on this
// Mac is never offered and an existing binding to it reads as unavailable.
func (h *Handler) SetMacCalendars(host MacCalendarHost) {
	h.mac = host
}

func isMacConnector(serverName string) bool {
	return strings.TrimSpace(serverName) == calendar.MacCalendarsServerName
}

// macOffered reports whether Calendars on this Mac can be offered on this
// machine (FR15-FR17): the helper or a named stand-in is there, and it does not
// report "unsupported" (macOS 13 and older). A helper that is there but did not
// answer is still offered: choosing it then shows "temporarily unavailable"
// with a retry, which says more than hiding it.
func (h *Handler) macOffered(ctx context.Context) bool {
	if h.mac == nil || h.mac.Locate().Path == "" {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, macStatusBudget)
	defer cancel()
	status, err := h.mac.Status(ctx)
	return err != nil || status.Access != maccalendar.AccessUnsupported
}

// offeredPresets is ShippedPresets less what cannot work on this machine.
func (h *Handler) offeredPresets(ctx context.Context) []calendar.ConnectorPreset {
	shipped := calendar.ShippedPresets()
	out := make([]calendar.ConnectorPreset, 0, len(shipped))
	for _, p := range shipped {
		if p.Local && !h.macOffered(ctx) {
			continue
		}
		out = append(out, p)
	}
	return out
}

// liveConnectorStatus is the production connectorStatusFn.
func (h *Handler) liveConnectorStatus(serverName string) connectorStatus {
	if isMacConnector(serverName) {
		return h.macConnectorStatus()
	}
	return h.registryConnectorStatus(serverName)
}

// macConnectorStatus turns the macOS permission into the connector status the
// setup-state derivation already reads: "allowed" is connected; every other
// answer is auth_required, with Access saying which; a helper that cannot be
// run or does not answer is degraded.
func (h *Handler) macConnectorStatus() connectorStatus {
	out := connectorStatus{Present: true, Transport: calendar.MacStdioTransport, Kind: connectorKindMac}
	if h.config != nil {
		if _, err := h.config.GetServer(calendar.MacCalendarsServerName); err != nil {
			out.Present = false
			return out
		}
	}
	if h.registry != nil {
		if status, err := h.registry.GetServerStatus(calendar.MacCalendarsServerName); err == nil {
			out.Status = status
		}
	}
	if h.mac == nil {
		out.Degraded, out.Access = true, macAccessUnavailable
		return out
	}
	ctx, cancel := context.WithTimeout(context.Background(), macStatusBudget)
	defer cancel()
	status, err := h.mac.Status(ctx)
	if err != nil {
		out.Degraded, out.Access = true, macAccessUnavailable
		var unavailable *maccalendar.UnavailableError
		if errors.As(err, &unavailable) {
			out.AccessReason = unavailable.Reason
		}
		return out
	}
	out.Access, out.AccessReason = string(status.Access), status.Reason
	if status.Access == maccalendar.AccessAllowed {
		out.Connected = true
	} else {
		out.AuthRequired = true
	}
	return out
}

// liveToolCaller is the production toolCallerFor.
func (h *Handler) liveToolCaller(serverName string) calendar.ToolCaller {
	if isMacConnector(serverName) {
		return h.macToolCaller()
	}
	return h.registryToolCaller(serverName)
}

// macToolCaller calls the helper's tools through the MCP registry, starting
// the helper when it is not running.
//
// A helper that crashed is restarted and the read tried once more, so one
// crash costs a restart, not a calendar missing from the day: the gateway
// reads each selected calendar separately, and a read that quietly lost one of
// them would look like a free afternoon. A helper that is too slow, or that
// fails again, is stopped and set aside for a few seconds: every read in that
// window fails at once, so the page reports the calendar as temporarily
// unavailable (FR19) instead of waiting out the timeout once per calendar.
func (h *Handler) macToolCaller() calendar.ToolCaller {
	return func(ctx context.Context, toolName string, args map[string]any) (any, error) {
		if h.registry == nil {
			return nil, fmt.Errorf("mcp registry is unavailable")
		}
		if h.macSetAside() {
			return nil, errMacUnavailable
		}
		res, err := h.callMac(ctx, toolName, args)
		if err != nil && ctx.Err() == nil && !errors.Is(err, context.DeadlineExceeded) {
			res, err = h.callMac(ctx, toolName, args)
		}
		if err != nil {
			if ctx.Err() == nil {
				h.setMacAside()
			}
			return nil, fmt.Errorf("%w: %v", errMacUnavailable, err)
		}
		if res != nil && res.IsError {
			// The helper's own refusals (access off, an unknown calendar) carry
			// no calendar data, so they are safe and useful to pass on.
			return nil, fmt.Errorf("calendars on this Mac: %s", toolErrorText(res))
		}
		return decodeToolResult(res)
	}
}

// errMacUnavailable is every read failure that is the helper's, not the
// calendar's: it crashed, hung, or could not be started.
var errMacUnavailable = errors.New("calendars on this Mac are temporarily unavailable")

// macSetAsideFor is how long a helper that failed twice or timed out is left
// alone before the next read starts it again.
const macSetAsideFor = 10 * time.Second

// callMac makes one call, starting the helper first when it is not running.
// A failed call stops the helper so the next call starts a fresh one.
func (h *Handler) callMac(ctx context.Context, toolName string, args map[string]any) (*mcp.ToolCallResult, error) {
	if err := h.ensureMacServerRunning(); err != nil {
		return nil, err
	}
	callCtx, cancel := context.WithTimeout(ctx, macCallTimeout)
	defer cancel()
	name := calendar.MacCalendarsServerName
	res, err := h.registry.CallTool(callCtx, name, toolName, args)
	switch {
	case err == nil:
		return res, nil
	case ctx.Err() != nil:
		// The caller left; the helper is fine.
		return nil, err
	case callCtx.Err() != nil:
		// A hung helper takes seconds to stop. The read does not wait for
		// that: it is set aside meanwhile, so nothing starts it again early.
		go func() { _ = h.registry.StopServer(name) }()
		return nil, fmt.Errorf("the helper did not answer in time: %w", context.DeadlineExceeded)
	default:
		_ = h.registry.StopServer(name)
		return nil, err
	}
}

func (h *Handler) macSetAside() bool {
	return time.Now().UnixNano() < h.macAsideUntil.Load()
}

func (h *Handler) setMacAside() {
	h.macAsideUntil.Store(time.Now().Add(macSetAsideFor).UnixNano())
}

// ensureMacServerRunning starts the helper's MCP server when it is not
// running. The registry entry comes from the saved MCP config, whose command
// names the helper rather than locating it; the registry finds it now.
func (h *Handler) ensureMacServerRunning() error {
	h.macMu.Lock()
	defer h.macMu.Unlock()
	name := calendar.MacCalendarsServerName
	server, err := h.registry.GetServer(name)
	if err != nil {
		if h.config == nil {
			return err
		}
		cfg, cfgErr := h.config.GetServer(name)
		if cfgErr != nil {
			return fmt.Errorf("calendars on this Mac is not set up: %w", cfgErr)
		}
		if err := h.registry.AddServer(*cfg); err != nil {
			return err
		}
		if server, err = h.registry.GetServer(name); err != nil {
			return err
		}
	}
	switch server.GetStatus() {
	case mcp.StatusRunning:
		return nil
	case mcp.StatusError:
		_ = h.registry.StopServer(name)
	}
	if err := h.registry.StartServer(name); err != nil {
		if server.GetStatus() == mcp.StatusRunning {
			return nil
		}
		return fmt.Errorf("could not start the helper: %w", err)
	}
	return nil
}

func toolErrorText(res *mcp.ToolCallResult) string {
	var parts []string
	for _, c := range res.Content {
		if tc, ok := c.(*sdkmcp.TextContent); ok && strings.TrimSpace(tc.Text) != "" {
			parts = append(parts, strings.TrimSpace(tc.Text))
		}
	}
	if len(parts) == 0 {
		return "the helper reported an error"
	}
	return strings.Join(parts, "; ")
}

// --- host actions -----------------------------------------------------------

type macAccessResponse struct {
	Access string `json:"access"`
	Reason string `json:"reason,omitempty"`
}

// MacAccess handles POST /api/calendar-ops/setup/mac-access: the person pressed
// Allow access. It asks macOS for full calendar access, which shows the macOS
// dialog when the state is "not asked", and answers once the person has
// chosen. This is the only way Ori asks, and it is a person's click on Ori's own
// page: the helper's MCP tools cannot ask, so no agent can.
func (h *Handler) MacAccess(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	if !h.macOffered(r.Context()) {
		writeGatewayError(w, &gatewayError{status: http.StatusConflict, code: string(calendar.SetupConnectorMissing), message: "Calendars on this Mac are not available here"})
		return
	}
	status, err := h.mac.RequestAccess(r.Context())
	if err != nil {
		if r.Context().Err() != nil {
			return // the person left; the request carries on without them
		}
		writeGatewayError(w, gwSetupState(calendar.SetupDegraded, "Calendars on this Mac are temporarily unavailable"))
		return
	}
	_ = orihttp.RespondSuccess(w, macAccessResponse{Access: string(status.Access), Reason: status.Reason})
}

type macPrivacySettingsResponse struct {
	Opened bool `json:"opened"`
}

// MacPrivacySettings handles POST /api/calendar-ops/setup/mac-privacy-settings:
// it opens System Settings at Privacy & Security › Calendars. After a refusal
// macOS never asks again, so this is the one way back to "allowed". A sandboxed
// server skips the launch (internal/platform) and says it did not open.
func (h *Handler) MacPrivacySettings(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	if h.goos != "darwin" {
		writeGatewayError(w, &gatewayError{status: http.StatusConflict, code: orihttp.ErrCodeBadRequest, message: "System Settings exists only on a Mac"})
		return
	}
	if platform.DesktopOpenDisabled() {
		_ = orihttp.RespondSuccess(w, macPrivacySettingsResponse{Opened: false})
		return
	}
	if err := h.openURL(macPrivacyCalendarsURL); err != nil {
		orihttp.InternalError(w, "could not open System Settings")
		return
	}
	_ = orihttp.RespondSuccess(w, macPrivacySettingsResponse{Opened: true})
}

// defaultGOOS is the platform MacPrivacySettings answers for.
var defaultGOOS = runtime.GOOS

// macCallTimeout bounds one read through the helper. A helper that takes
// longer is stopped, and the read reports the calendar as unavailable. A
// variable so tests can make a slow helper quick to observe.
var macCallTimeout = 20 * time.Second
