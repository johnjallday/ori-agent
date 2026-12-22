package maccalendar

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/platform"
)

// EnvHelper names a stand-in program to run in place of the helper. A demo or
// a test sets it to a program with made-up calendars (see
// tests/fixtures/fake-mac-calendars), so the whole flow runs without the
// calendar framework and without a macOS dialog. It is honoured on every
// platform and even when the sandbox switch is on: a stand-in cannot reach
// the real calendars.
const EnvHelper = "ORI_MAC_CALENDAR_HELPER"

// EnvStandInPrefix begins the names of a stand-in's own settings. They are
// handed to a stand-in the operator named, and to no other program.
const EnvStandInPrefix = "FAKE_MAC_CALENDARS_"

// ReasonHelperMissing: no helper was found beside the server, or the named
// stand-in does not exist.
const ReasonHelperMissing = "helper_missing"

const (
	// statusTimeout bounds one status run. The first start of a program from a
	// newly downloaded app can take a few seconds while macOS checks it.
	statusTimeout = 10 * time.Second
	// statusTTL is how long a status answer is reused. Several reads in one page
	// load share one run; a permission switched in System Settings still shows
	// within seconds.
	statusTTL = 2 * time.Second
	// requestGrace is how much longer than the helper's own timeout the host
	// waits for request-access before giving up on the process.
	requestGrace = 15 * time.Second
)

// Location says where the helper is, or why there is none to run.
type Location struct {
	// Path is the program to run, empty when there is none.
	Path string
	// StandIn is true when EnvHelper named the program.
	StandIn bool
	// EnvNames are the variables of Ori's environment a stand-in takes its
	// settings from (EnvStandInPrefix). Always empty for the real helper.
	EnvNames []string
	// Reason is why Path is empty: ReasonNotMac, ReasonSandboxed or
	// ReasonHelperMissing.
	Reason string
}

// UnavailableError reports that the helper could not be run or did not answer
// usably: it is missing, it crashed, or it was too slow. It is "temporarily
// unavailable" to a person, never an empty calendar.
type UnavailableError struct {
	Reason string
	Err    error
}

func (e *UnavailableError) Error() string {
	switch {
	case e.Err != nil && e.Reason != "":
		return fmt.Sprintf("calendars on this Mac are unavailable (%s): %v", e.Reason, e.Err)
	case e.Err != nil:
		return fmt.Sprintf("calendars on this Mac are unavailable: %v", e.Err)
	default:
		return fmt.Sprintf("calendars on this Mac are unavailable (%s)", e.Reason)
	}
}

func (e *UnavailableError) Unwrap() error { return e.Err }

// Host finds the helper and runs its status and request-access subcommands
// for Ori's server. It never runs request-access on its own: only
// RequestAccess does, and only the setup page's Allow access button calls it.
type Host struct {
	getenv         func(string) string
	environ        func() []string
	goos           string
	executable     func() (string, error)
	sandboxed      func() bool
	isProgram      func(string) bool
	run            func(ctx context.Context, path string, args ...string) ([]byte, error)
	now            func() time.Time
	requestTimeout time.Duration

	// statusMu makes concurrent Status calls share one run.
	statusMu sync.Mutex
	mu       sync.Mutex
	cached   cachedStatus
	inflight *accessRequest
}

type cachedStatus struct {
	path   string
	at     time.Time
	status Status
	err    error
}

type accessRequest struct {
	done   chan struct{}
	status Status
	err    error
}

// NewHost returns a Host for this process: it reads the real environment,
// checks the sandbox switch through internal/platform, and looks for the
// helper beside the running server.
func NewHost() *Host {
	return &Host{
		getenv:         os.Getenv,
		environ:        os.Environ,
		goos:           runtime.GOOS,
		executable:     os.Executable,
		sandboxed:      platform.DesktopOpenDisabled,
		isProgram:      isProgramFile,
		run:            runProgram,
		now:            time.Now,
		requestTimeout: DefaultRequestTimeout,
	}
}

// Locate finds the program to run. It is called each time the helper is
// needed, so a moved or updated app is found where it now is.
func (h *Host) Locate() Location {
	if named := strings.TrimSpace(h.getenv(EnvHelper)); named != "" {
		if abs, err := filepath.Abs(named); err == nil {
			named = abs
		}
		if h.isProgram(named) {
			return Location{Path: named, StandIn: true, EnvNames: standInEnvNames(h.environ())}
		}
		return Location{StandIn: true, Reason: ReasonHelperMissing}
	}
	if h.goos != "darwin" {
		return Location{Reason: ReasonNotMac}
	}
	// A sandboxed server (demo, smoke, e2e) never runs the real helper: the
	// calendar permission ignores its HOME override, so it would read the real
	// calendars of whoever runs it.
	if h.sandboxed() {
		return Location{Reason: ReasonSandboxed}
	}
	for _, candidate := range h.candidates() {
		if h.isProgram(candidate) {
			return Location{Path: candidate}
		}
	}
	return Location{Reason: ReasonHelperMissing}
}

// candidates lists where the helper may be: beside the server (the Mac app
// keeps both in Contents/Resources, a developer build both in bin/), and
// bin/ under the working directory for `go run ./cmd/server`.
func (h *Host) candidates() []string {
	var out []string
	if exe, err := h.executable(); err == nil && exe != "" {
		if resolved, err := filepath.EvalSymlinks(exe); err == nil {
			exe = resolved
		}
		dir := filepath.Dir(exe)
		out = append(out,
			filepath.Join(dir, HelperBinaryName),
			filepath.Join(dir, "..", "Resources", HelperBinaryName),
		)
	}
	if abs, err := filepath.Abs(filepath.Join("bin", HelperBinaryName)); err == nil {
		out = append(out, abs)
	}
	return out
}

func standInEnvNames(environ []string) []string {
	var names []string
	for _, entry := range environ {
		if name, _, ok := strings.Cut(entry, "="); ok && strings.HasPrefix(name, EnvStandInPrefix) {
			names = append(names, name)
		}
	}
	return names
}

// ResolveCommand is the MCP registry's resolver for BuiltinCommand: the path
// to start the helper's mcp subcommand from, found now, and the variables of
// Ori's environment it reads.
func (h *Host) ResolveCommand() (path string, envNames []string, err error) {
	return h.Locate().Command()
}

// Command is what to start for BuiltinCommand from this location, or why
// nothing can be.
func (l Location) Command() (path string, envNames []string, err error) {
	if l.Path == "" {
		return "", nil, &UnavailableError{Reason: l.Reason}
	}
	return l.Path, l.EnvNames, nil
}

// Status reports the permission state. It never causes a dialog. A helper
// that is missing, crashes or is too slow is an *UnavailableError.
func (h *Host) Status(ctx context.Context) (Status, error) {
	loc := h.Locate()
	if loc.Path == "" {
		return Status{}, &UnavailableError{Reason: loc.Reason}
	}

	h.statusMu.Lock()
	defer h.statusMu.Unlock()
	h.mu.Lock()
	cached := h.cached
	h.mu.Unlock()
	if cached.path == loc.Path && !cached.at.IsZero() && h.now().Sub(cached.at) < statusTTL {
		return cached.status, cached.err
	}

	runCtx, cancel := context.WithTimeout(ctx, statusTimeout)
	defer cancel()
	out, err := h.run(runCtx, loc.Path, CommandStatus)
	status, err := decodeStatus(out, err)

	h.mu.Lock()
	h.cached = cachedStatus{path: loc.Path, at: h.now(), status: status, err: err}
	h.mu.Unlock()
	return status, err
}

// RequestAccess asks macOS for full calendar access through the helper and
// reports the state after the person answers (or after the helper's timeout,
// when it is still "not asked"). Concurrent calls share one request, so one
// press shows one dialog. The request outlives ctx: leaving the page while
// the dialog is up must not kill the helper that is waiting for the answer.
func (h *Host) RequestAccess(ctx context.Context) (Status, error) {
	loc := h.Locate()
	if loc.Path == "" {
		return Status{}, &UnavailableError{Reason: loc.Reason}
	}

	h.mu.Lock()
	req := h.inflight
	if req == nil {
		req = &accessRequest{done: make(chan struct{})}
		h.inflight = req
		// #nosec G118 -- deliberately detached from the caller's request: a
		// person leaving the page while the macOS dialog is up must not kill
		// the helper waiting for their answer. runRequest bounds it with its
		// own timeout (the helper's plus requestGrace).
		go h.runRequest(loc.Path, req)
	}
	h.mu.Unlock()

	select {
	case <-req.done:
		return req.status, req.err
	case <-ctx.Done():
		return Status{}, ctx.Err()
	}
}

func (h *Host) runRequest(path string, req *accessRequest) {
	ctx, cancel := context.WithTimeout(context.Background(), h.requestTimeout+requestGrace)
	defer cancel()
	out, err := h.run(ctx, path, CommandRequestAccess, "-timeout", h.requestTimeout.String())
	req.status, req.err = decodeStatus(out, err)

	h.mu.Lock()
	h.inflight = nil
	// The answer changes the state; the next Status reads it fresh.
	h.cached = cachedStatus{}
	h.mu.Unlock()
	close(req.done)
}

// decodeStatus reads a status subcommand's answer.
func decodeStatus(out []byte, runErr error) (Status, error) {
	if runErr != nil {
		return Status{}, &UnavailableError{Err: runErr}
	}
	var status Status
	if err := json.Unmarshal(bytes.TrimSpace(out), &status); err != nil {
		return Status{}, &UnavailableError{Err: errors.New("the helper's answer was not a status")}
	}
	switch status.Access {
	case AccessNotAsked, AccessAllowed, AccessDenied, AccessRestricted, AccessAddOnly, AccessUnsupported:
		return status, nil
	default:
		return Status{}, &UnavailableError{Err: fmt.Errorf("the helper reported an unknown state %q", status.Access)}
	}
}

// runProgram runs the helper and returns its stdout. Its stderr is dropped:
// the helper never writes calendar data there, and Ori does not need its
// diagnostics to decide anything.
func runProgram(ctx context.Context, path string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, path, args...) // #nosec G204 -- path is the located helper or the stand-in the operator named
	cmd.Stderr = io.Discard
	cmd.WaitDelay = 2 * time.Second
	out, err := cmd.Output()
	if ctxErr := ctx.Err(); ctxErr != nil {
		return nil, fmt.Errorf("the helper did not answer in time: %w", ctxErr)
	}
	return out, err
}

func isProgramFile(path string) bool {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	if runtime.GOOS == "windows" {
		return true
	}
	return info.Mode().Perm()&0o111 != 0
}
