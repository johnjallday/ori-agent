package maccontacts

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"
)

func program(t *testing.T, path string) string {
	t.Helper()
	if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 9\n"), 0o700); err != nil { // #nosec G306 -- a program for this test
		t.Fatal(err)
	}
	return path
}

// The one rule of this package: a server that is not a person's own Ori never
// starts the real helper, with a stand-in named, without one, and with the
// real helper lying beside it or named.
func TestLocate_WhoGetsTheRealHelper(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	real := program(t, filepath.Join(dir, HelperBinaryName))
	standin := program(t, filepath.Join(dir, "stand-in"))
	link := filepath.Join(dir, "innocent")
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	for name, c := range map[string]struct {
		own   bool
		goos  string
		named string
		want  Location
	}{
		"own Ori":                              {true, "darwin", "", Location{Path: real}},
		"own Ori ignores a stand-in":           {true, "darwin", standin, Location{Path: real}},
		"own Ori on another system":            {true, "linux", standin, Location{Reason: ReasonNotMac}},
		"another server":                       {false, "darwin", "", Location{Reason: ReasonSandboxed}},
		"another server on another system":     {false, "linux", "", Location{Reason: ReasonNotMac}},
		"another server with a stand-in":       {false, "darwin", standin, Location{Path: standin}},
		"another server with one on Linux":     {false, "linux", standin, Location{Path: standin}},
		"another server told the real one":     {false, "darwin", real, Location{Reason: ReasonSandboxed}},
		"another server told a link to it":     {false, "darwin", link, Location{Reason: ReasonSandboxed}},
		"another server with one that is gone": {false, "darwin", filepath.Join(dir, "gone"), Location{Reason: ReasonHelperMissing}},
	} {
		t.Run(name, func(t *testing.T) {
			h := NewHost(c.own)
			h.goos = c.goos
			h.getenv = func(name string) string {
				if name == EnvStandIn {
					return c.named
				}
				return ""
			}
			h.executable = func() (string, error) { return filepath.Join(dir, "ori-agent"), nil }
			if got := h.Locate(); got != c.want {
				t.Fatalf("got %+v, want %+v", got, c.want)
			}
		})
	}
}

func TestLocate_NoHelperBesideTheServer(t *testing.T) {
	t.Chdir(t.TempDir())
	h := NewHost(true)
	h.goos = "darwin"
	h.executable = func() (string, error) { return filepath.Join(t.TempDir(), "ori-agent"), nil }
	if got := h.Locate(); got != (Location{Reason: ReasonHelperMissing}) {
		t.Fatalf("got %+v", got)
	}
}

// Even a host built as a person's own does not start a program of the real
// helper's name inside a Go test.
func TestAGoTestNeverStartsTheRealHelper(t *testing.T) {
	dir := t.TempDir()
	ran := filepath.Join(dir, "ran")
	helper := filepath.Join(dir, HelperBinaryName)
	if err := os.WriteFile(helper, []byte("#!/bin/sh\ntouch '"+ran+"'\necho '{\"status\":{\"access\":\"allowed\"}}'\n"), 0o700); err != nil { // #nosec G306 -- a program for this test
		t.Fatal(err)
	}
	h := NewHost(true)
	h.goos = "darwin"
	h.executable = func() (string, error) { return filepath.Join(dir, "ori-agent"), nil }
	_, statusErr := h.Status(t.Context())
	_, askErr := h.RequestAccess(t.Context())
	_, readErr := h.Read(t.Context())
	_, addErr := h.Add(t.Context(), AddRequest{})
	_, undoErr := h.Undo(t.Context(), Wrote{})
	for _, err := range []error{statusErr, askErr, readErr, addErr, undoErr} {
		if !errors.Is(err, ErrNoAnswer) {
			t.Errorf("error is %v", err)
		}
	}
	if _, err := os.Stat(ran); err == nil {
		t.Fatal("the program ran")
	}
}

// scripted is a host on a program that answers from a function.
func scripted(answer func(ctx context.Context, args []string) (Answer, error)) (*Host, func() []string) {
	var mu sync.Mutex
	var runs []string
	h := NewStandInHost(func(ctx context.Context, _ string, _ []byte, args ...string) ([]byte, error) {
		mu.Lock()
		runs = append(runs, args[0])
		mu.Unlock()
		got, err := answer(ctx, args)
		if err != nil {
			return nil, err
		}
		return json.Marshal(got)
	}, time.Second)
	return h, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(runs)
	}
}

func TestOnePressOneDialog(t *testing.T) {
	answered := make(chan struct{})
	h, runs := scripted(func(_ context.Context, args []string) (Answer, error) {
		if args[0] == CommandRequestAccess {
			<-answered
			return Answer{Status: Status{Access: AccessAllowed}}, nil
		}
		return Answer{Status: Status{Access: AccessNotAsked}}, nil
	})
	if status, _ := h.Status(t.Context()); status.Access != AccessNotAsked || h.Asking() {
		t.Fatal("asked before the press")
	}
	// The page that pressed is left: the question stays.
	left, leave := context.WithCancel(t.Context())
	leave()
	if _, err := h.RequestAccess(left); !errors.Is(err, context.Canceled) {
		t.Fatalf("error is %v", err)
	}
	var both sync.WaitGroup
	for range 2 {
		both.Go(func() {
			if status, err := h.RequestAccess(t.Context()); err != nil || status.Access != AccessAllowed {
				t.Errorf("%+v, %v", status, err)
			}
		})
	}
	if !h.Asking() {
		t.Error("it does not say that it asks")
	}
	time.Sleep(20 * time.Millisecond) // for both presses to be under way
	if got := runs(); slices.Index(got, CommandRequestAccess) != len(got)-1 {
		t.Errorf("runs: %q", got)
	}
	close(answered)
	both.Wait()
	if h.Asking() {
		t.Error("it still says that it asks")
	}
}

func TestStatusIsReusedAndForgotten(t *testing.T) {
	access := AccessAllowed
	h, runs := scripted(func(context.Context, []string) (Answer, error) {
		return Answer{Status: Status{Access: access}, Book: &Book{}}, nil
	})
	now := time.Now()
	h.now = func() time.Time { return now }
	for range 3 {
		_, _ = h.Status(t.Context())
	}
	if len(runs()) != 1 {
		t.Fatalf("runs: %q", runs())
	}
	access = AccessDenied
	// Every answer brings the permission along.
	_, _ = h.Read(t.Context())
	if status, _ := h.Status(t.Context()); status.Access != AccessDenied || len(runs()) != 2 {
		t.Fatalf("%s after %q", status.Access, runs())
	}
	now = now.Add(statusTTL)
	_, _ = h.Status(t.Context())
	if len(runs()) != 3 {
		t.Fatalf("runs: %q", runs())
	}
}

// A page that is left while Ori looks leaves no failure for the next one.
func TestStatusOfACallerThatLeft(t *testing.T) {
	h, _ := scripted(func(ctx context.Context, _ []string) (Answer, error) {
		if ctx.Err() != nil {
			return Answer{}, ctx.Err()
		}
		return Answer{Status: Status{Access: AccessAllowed}}, nil
	})
	left, leave := context.WithCancel(t.Context())
	leave()
	if _, err := h.Status(left); err == nil {
		t.Fatal("no failure for the caller that left")
	}
	if status, err := h.Status(t.Context()); err != nil || status.Access != AccessAllowed {
		t.Fatalf("%s, %v", status.Access, err)
	}
}

func TestAnswersThatAreNone(t *testing.T) {
	allowed := Answer{Status: Status{Access: AccessAllowed}}
	for name, c := range map[string]struct {
		answer Answer
		err    error
	}{
		"it crashed":            {err: errors.New("exit 3: Dana +15555550142")},
		"no permission named":   {answer: Answer{}},
		"an unknown permission": {answer: Answer{Status: Status{Access: "sure"}}},
		"no book, no outcome":   {answer: allowed},
	} {
		h, _ := scripted(func(context.Context, []string) (Answer, error) { return c.answer, c.err })
		_, readErr := h.Read(t.Context())
		_, addErr := h.Add(t.Context(), AddRequest{})
		if !errors.Is(readErr, ErrNoAnswer) || !errors.Is(addErr, ErrNoAnswer) || readErr.Error() != ErrNoAnswer.Error() {
			t.Errorf("%s: %v and %v", name, readErr, addErr)
		}
	}
	h, _ := scripted(func(ctx context.Context, _ []string) (Answer, error) {
		<-ctx.Done()
		return Answer{}, ctx.Err()
	})
	h.readTimeout = 5 * time.Millisecond
	if _, err := h.Read(t.Context()); !errors.Is(err, ErrNoAnswer) {
		t.Errorf("too slow: %v", err)
	}
}

func TestNothingToStart(t *testing.T) {
	h := NewHost(false)
	h.goos = "darwin"
	h.getenv = func(string) string { return "" }
	h.run = func(context.Context, string, []byte, ...string) ([]byte, error) {
		t.Error("something was started")
		return nil, nil
	}
	want := Status{Access: AccessUnsupported, Reason: ReasonSandboxed}
	if status, err := h.Status(t.Context()); status != want || err != nil {
		t.Errorf("status: %+v, %v", status, err)
	}
	if status, err := h.RequestAccess(t.Context()); status != want || err != nil {
		t.Errorf("request: %+v, %v", status, err)
	}
	for _, do := range []func() (Answer, error){
		func() (Answer, error) { return h.Read(t.Context()) },
		func() (Answer, error) { return h.Add(t.Context(), AddRequest{}) },
		func() (Answer, error) { return h.Undo(t.Context(), Wrote{}) },
	} {
		if answer, err := do(); answer.Status != want || !errors.Is(err, ErrNotStarted) {
			t.Errorf("%+v, %v", answer.Status, err)
		}
	}
}

// The real program run, with a stand-in that is no more than a script.
func TestRunProgram(t *testing.T) {
	path := filepath.Join(t.TempDir(), "stand-in")
	if err := os.WriteFile(path, []byte("#!/bin/sh\necho \"$1 $(cat)\"\necho secret >&2\n"), 0o700); err != nil { // #nosec G306 -- a program for this test
		t.Fatal(err)
	}
	out, err := runProgram(t.Context(), path, []byte("input"), "read")
	if err != nil || string(out) != "read input\n" {
		t.Fatalf("%q, %v", out, err)
	}
}
