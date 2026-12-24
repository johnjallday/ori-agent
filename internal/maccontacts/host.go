package maccontacts

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

// EnvStandIn names a program to run in place of the helper, with a made-up
// address book (tests/fixtures/fake-mac-contacts). Only an isolated server
// reads it. A person's own Ori ignores it, also when a .env file sets it.
const EnvStandIn = "ORI_MAC_CONTACTS_HELPER"

const (
	// statusTimeout bounds one look at the permission. The first start of a
	// program from a newly downloaded app can take a few seconds.
	statusTimeout = 10 * time.Second
	readTimeout   = 20 * time.Second
	writeTimeout  = 40 * time.Second
	// statusTTL is how long a permission is reused.
	statusTTL = 2 * time.Second
	// requestGrace is how much longer than the helper's own timeout the host
	// waits for request-access.
	requestGrace = 15 * time.Second
	// maxAnswerBytes is the largest answer taken.
	maxAnswerBytes = 64 << 20
)

// ErrNoAnswer means that the helper crashed, was too slow, or answered what Ori
// does not understand. After an add or an undo it leaves open what was written.
var ErrNoAnswer = errors.New("the contacts helper gave no usable answer")

// ErrNotStarted means that there was no helper to start, so nothing happened.
var ErrNotStarted = errors.New("there is no contacts helper to run")

// Location says where the helper is, or why there is none to run.
type Location struct {
	Path   string
	Reason string
}

// RunFunc runs the program at path and returns what it printed.
type RunFunc func(ctx context.Context, path string, stdin []byte, args ...string) ([]byte, error)

// Host finds the helper and runs it for Ori's server.
//
// Only a server that talks to Beeper Desktop itself is a person's own Ori, and
// only that one ever starts the real helper: to look, to ask or to write. Every
// other server gets the stand-in it was given, or none.
type Host struct {
	own        bool
	getenv     func(string) string
	goos       string
	executable func() (string, error)
	isProgram  func(string) bool
	run        RunFunc
	now        func() time.Time

	statusTimeout, readTimeout, writeTimeout, requestTimeout time.Duration

	statusMu sync.Mutex // concurrent looks share one run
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

// NewHost returns the host for this process. own is beeper.Target.Desktop of
// the server's Beeper: true for a person's own Ori only.
func NewHost(own bool) *Host {
	return &Host{
		own: own, getenv: os.Getenv, goos: runtime.GOOS, executable: os.Executable, isProgram: isProgramFile, run: runProgram, now: time.Now,
		statusTimeout: statusTimeout, readTimeout: readTimeout, writeTimeout: writeTimeout, requestTimeout: DefaultRequestTimeout,
	}
}

// NewStandInHost returns a host for tests that runs a stand-in's code in this
// process. patience bounds each run.
func NewStandInHost(run RunFunc, patience time.Duration) *Host {
	h := NewHost(false)
	h.getenv = func(string) string { return "a stand-in in this process" }
	h.isProgram = func(string) bool { return true }
	h.run = run
	h.statusTimeout, h.readTimeout, h.writeTimeout = patience, patience, patience
	return h
}

// Locate finds the program to run. It is called each time, so a moved or
// updated app is found where it now is.
func (h *Host) Locate() Location {
	if !h.own {
		return h.locateStandIn()
	}
	if h.goos != "darwin" {
		return Location{Reason: ReasonNotMac}
	}
	for _, candidate := range h.candidates() {
		if h.isProgram(candidate) {
			return Location{Path: candidate}
		}
	}
	return Location{Reason: ReasonHelperMissing}
}

func (h *Host) locateStandIn() Location {
	named := strings.TrimSpace(h.getenv(EnvStandIn))
	if named == "" {
		if h.goos != "darwin" {
			return Location{Reason: ReasonNotMac}
		}
		return Location{Reason: ReasonSandboxed}
	}
	if abs, err := filepath.Abs(named); err == nil {
		named = abs
	}
	if isHelper(named) {
		return Location{Reason: ReasonSandboxed}
	}
	if !h.isProgram(named) {
		return Location{Reason: ReasonHelperMissing}
	}
	return Location{Path: named}
}

// isHelper knows the real helper by its name, also behind a link.
func isHelper(path string) bool {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		resolved = path
	}
	return filepath.Base(path) == HelperBinaryName || filepath.Base(resolved) == HelperBinaryName
}

// candidates lists where the helper may be: beside the server (the Mac app
// keeps both in Contents/Resources, a developer build both in bin/), and bin/
// under the working directory for `go run ./cmd/server`.
func (h *Host) candidates() []string {
	var out []string
	if exe, err := h.executable(); err == nil && exe != "" {
		if resolved, err := filepath.EvalSymlinks(exe); err == nil {
			exe = resolved
		}
		dir := filepath.Dir(exe)
		out = append(out, filepath.Join(dir, HelperBinaryName), filepath.Join(dir, "..", "Resources", HelperBinaryName))
	}
	if abs, err := filepath.Abs(filepath.Join("bin", HelperBinaryName)); err == nil {
		out = append(out, abs)
	}
	return out
}

// Status reports the permission. It never causes a dialog. Where there is no
// helper it is AccessUnsupported.
func (h *Host) Status(ctx context.Context) (Status, error) {
	loc := h.Locate()
	if loc.Path == "" {
		return Status{Access: AccessUnsupported, Reason: loc.Reason}, nil
	}
	h.statusMu.Lock()
	defer h.statusMu.Unlock()
	h.mu.Lock()
	cached := h.cached
	h.mu.Unlock()
	if since := h.now().Sub(cached.at); cached.path == loc.Path && since >= 0 && since < statusTTL {
		return cached.status, cached.err
	}
	answer, err := h.ask(ctx, h.statusTimeout, loc.Path, nil, CommandStatus)
	if ctx.Err() == nil { // a caller that left says nothing about the helper
		h.remember(cachedStatus{path: loc.Path, at: h.now(), status: answer.Status, err: err})
	}
	return answer.Status, err
}

func (h *Host) remember(status cachedStatus) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.cached = status
}

// Asking reports whether macOS's dialog waits for the person's answer.
func (h *Host) Asking() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.inflight != nil
}

// RequestAccess asks macOS through the helper and reports the permission after
// the person answered, or after the helper's timeout. Only the press on Allow
// access calls it. Concurrent calls share one request, so one press shows one
// dialog. It outlives ctx: leaving the page while the dialog is up must not
// kill the helper that waits for the answer.
func (h *Host) RequestAccess(ctx context.Context) (Status, error) {
	loc := h.Locate()
	if loc.Path == "" {
		return Status{Access: AccessUnsupported, Reason: loc.Reason}, nil
	}
	h.mu.Lock()
	request := h.inflight
	if request == nil {
		request = &accessRequest{done: make(chan struct{})}
		h.inflight = request
		// #nosec G118 -- detached from the caller's request on purpose, as
		// above; it is bounded by the helper's own timeout plus requestGrace.
		go func() {
			answer, err := h.ask(context.Background(), h.requestTimeout+requestGrace, loc.Path, nil, CommandRequestAccess, "-timeout", h.requestTimeout.String())
			request.status, request.err = answer.Status, err
			h.mu.Lock()
			h.inflight, h.cached = nil, cachedStatus{}
			h.mu.Unlock()
			close(request.done)
		}()
	}
	h.mu.Unlock()
	select {
	case <-request.done:
		return request.status, request.err
	case <-ctx.Done():
		return Status{}, ctx.Err()
	}
}

// Read returns the address book. Without the permission there is none in the
// answer.
func (h *Host) Read(ctx context.Context) (Answer, error) {
	return h.work(ctx, h.readTimeout, nil, CommandRead)
}

// Add writes one change. ErrNotStarted means that nothing was written.
func (h *Host) Add(ctx context.Context, asked AddRequest) (Answer, error) {
	return h.work(ctx, h.writeTimeout, asked, CommandAdd)
}

// Undo takes back what Add wrote. ErrNotStarted means that nothing was removed.
func (h *Host) Undo(ctx context.Context, wrote Wrote) (Answer, error) {
	return h.work(ctx, h.writeTimeout, wrote, CommandUndo)
}

func (h *Host) work(ctx context.Context, timeout time.Duration, asked any, command string) (Answer, error) {
	loc := h.Locate()
	if loc.Path == "" {
		return Answer{Status: Status{Access: AccessUnsupported, Reason: loc.Reason}}, ErrNotStarted
	}
	var stdin []byte
	if asked != nil {
		var err error
		if stdin, err = json.Marshal(asked); err != nil {
			return Answer{}, ErrNotStarted
		}
	}
	answer, err := h.ask(ctx, timeout, loc.Path, stdin, command)
	if err == nil {
		h.remember(cachedStatus{path: loc.Path, at: h.now(), status: answer.Status})
		if answer.Status.Access == AccessAllowed && ((command == CommandRead && answer.Book == nil) || (command != CommandRead && answer.Outcome == "")) {
			return Answer{}, ErrNoAnswer
		}
	}
	return answer, err
}

// ask runs the helper once. Its errors say nothing of what the helper printed.
func (h *Host) ask(ctx context.Context, timeout time.Duration, path string, stdin []byte, args ...string) (Answer, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	out, err := h.run(ctx, path, stdin, args...)
	if err != nil {
		return Answer{}, ErrNoAnswer
	}
	var answer Answer
	if json.Unmarshal(bytes.TrimSpace(out), &answer) != nil {
		return Answer{}, ErrNoAnswer
	}
	switch answer.Status.Access {
	case AccessNotAsked, AccessAllowed, AccessDenied, AccessRestricted, AccessUnsupported:
		return answer, nil
	default:
		return Answer{}, ErrNoAnswer
	}
}

// runProgram runs the helper. Its stderr is dropped. The program inherits
// Ori's environment, by which the helper checks for itself whose server it is.
func runProgram(ctx context.Context, path string, stdin []byte, args ...string) ([]byte, error) {
	// No Go test starts the real helper, whatever host it built.
	if testing.Testing() && isHelper(path) {
		return nil, ErrNotStarted
	}
	cmd := exec.CommandContext(ctx, path, args...) // #nosec G204 -- path is the located helper or the stand-in the operator named
	out := &boundedBuffer{left: maxAnswerBytes}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = bytes.NewReader(stdin), out, io.Discard
	cmd.WaitDelay = 2 * time.Second
	if err := cmd.Run(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

type boundedBuffer struct {
	bytes.Buffer
	left int
}

func (b *boundedBuffer) Write(data []byte) (int, error) {
	if b.left -= len(data); b.left < 0 {
		return 0, io.ErrShortBuffer
	}
	return b.Buffer.Write(data)
}

func isProgramFile(path string) bool {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	return runtime.GOOS == "windows" || info.Mode().Perm()&0o111 != 0
}
