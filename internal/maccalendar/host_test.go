package maccalendar

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// testHost builds a Host whose environment, files and helper runs are all
// fakes: nothing here starts a program.
func testHost(goos string, env map[string]string, programs ...string) *Host {
	files := map[string]bool{}
	for _, p := range programs {
		files[p] = true
	}
	return &Host{
		getenv: func(k string) string { return env[k] },
		environ: func() []string {
			var out []string
			for k, v := range env {
				out = append(out, k+"="+v)
			}
			return out
		},
		goos:           goos,
		executable:     func() (string, error) { return "/Applications/OriAgent.app/Contents/Resources/ori-agent", nil },
		sandboxed:      func() bool { return env["ORI_NO_DESKTOP_OPEN"] == "1" },
		isProgram:      func(p string) bool { return files[p] },
		now:            time.Now,
		requestTimeout: time.Minute,
		run: func(context.Context, string, ...string) ([]byte, error) {
			return nil, errors.New("no run expected")
		},
	}
}

const bundled = "/Applications/OriAgent.app/Contents/Resources/" + HelperBinaryName

func TestHost_Locate(t *testing.T) {
	standIn, _ := filepath.Abs("fake-mac-calendars")
	cases := []struct {
		name      string
		goos      string
		env       map[string]string
		programs  []string
		wantPath  string
		wantStand bool
		reason    string
	}{
		{name: "bundled helper on a Mac", goos: "darwin", programs: []string{bundled}, wantPath: bundled},
		{name: "not a Mac", goos: "linux", programs: []string{bundled}, reason: ReasonNotMac},
		{name: "sandboxed Mac never runs the real helper", goos: "darwin", env: map[string]string{"ORI_NO_DESKTOP_OPEN": "1"}, programs: []string{bundled}, reason: ReasonSandboxed},
		{name: "build without the helper", goos: "darwin", reason: ReasonHelperMissing},
		{name: "stand-in on Linux", goos: "linux", env: map[string]string{EnvHelper: "fake-mac-calendars"}, programs: []string{standIn}, wantPath: standIn, wantStand: true},
		{name: "stand-in in a sandbox", goos: "darwin", env: map[string]string{EnvHelper: standIn, "ORI_NO_DESKTOP_OPEN": "1"}, programs: []string{standIn, bundled}, wantPath: standIn, wantStand: true},
		{name: "named stand-in missing", goos: "darwin", env: map[string]string{EnvHelper: "/nowhere/fake"}, programs: []string{bundled}, wantStand: true, reason: ReasonHelperMissing},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			loc := testHost(tc.goos, tc.env, tc.programs...).Locate()
			if loc.Path != tc.wantPath || loc.StandIn != tc.wantStand || loc.Reason != tc.reason {
				t.Fatalf("Locate() = %+v, want path=%q standIn=%v reason=%q", loc, tc.wantPath, tc.wantStand, tc.reason)
			}
		})
	}
}

func TestHost_Locate_FindsTheHelperBesideAServerInMacOSOrBin(t *testing.T) {
	h := testHost("darwin", nil, "/Applications/OriAgent.app/Contents/Resources/"+HelperBinaryName)
	h.executable = func() (string, error) { return "/Applications/OriAgent.app/Contents/MacOS/OriAgent", nil }
	if loc := h.Locate(); loc.Path != filepath.Join("/Applications/OriAgent.app/Contents/MacOS", "..", "Resources", HelperBinaryName) {
		t.Fatalf("from Contents/MacOS: %+v", loc)
	}

	dev, _ := filepath.Abs(filepath.Join("bin", HelperBinaryName))
	h = testHost("darwin", nil, dev)
	h.executable = func() (string, error) { return "/var/folders/go-build123/exe/server", nil }
	if loc := h.Locate(); loc.Path != dev {
		t.Fatalf("go run from the repo root: %+v, want %s", loc, dev)
	}
}

func TestHost_ResolveCommandIsFoundWhenNeeded(t *testing.T) {
	env := map[string]string{}
	h := testHost("darwin", env, bundled)
	if path, _, err := h.ResolveCommand(); err != nil || path != bundled {
		t.Fatalf("ResolveCommand = %q, %v", path, err)
	}
	// The app moved: the next start finds it where it is now.
	moved := "/Users/someone/Applications/OriAgent.app/Contents/Resources/ori-agent"
	h.executable = func() (string, error) { return moved, nil }
	h.isProgram = func(p string) bool { return p == filepath.Join(filepath.Dir(moved), HelperBinaryName) }
	if path, _, _ := h.ResolveCommand(); path != filepath.Join(filepath.Dir(moved), HelperBinaryName) {
		t.Fatalf("after the app moved: %q", path)
	}
	env["ORI_NO_DESKTOP_OPEN"] = "1"
	var unavailable *UnavailableError
	if _, _, err := h.ResolveCommand(); !errors.As(err, &unavailable) || unavailable.Reason != ReasonSandboxed {
		t.Fatalf("sandboxed ResolveCommand err=%v", err)
	}
}

// A stand-in the operator named is handed its own settings and nothing else of
// Ori's; the real helper is handed none, whatever Ori's environment holds.
func TestHost_ResolveCommandNamesOnlyAStandInsOwnSettings(t *testing.T) {
	standIn, _ := filepath.Abs("fake-mac-calendars")
	env := map[string]string{"FAKE_MAC_CALENDARS_SET": "none", "ANTHROPIC_API_KEY": "k", "ORI_DATA_DIR": "/d"}
	if _, names, err := testHost("darwin", env, bundled).ResolveCommand(); err != nil || len(names) != 0 {
		t.Fatalf("real helper: names=%v err=%v", names, err)
	}
	env[EnvHelper] = standIn
	if path, names, err := testHost("darwin", env, standIn).ResolveCommand(); err != nil || path != standIn || len(names) != 1 || names[0] != "FAKE_MAC_CALENDARS_SET" {
		t.Fatalf("stand-in: path=%q names=%v err=%v", path, names, err)
	}
}

func TestHost_StatusRunsTheHelperAndReusesTheAnswerBriefly(t *testing.T) {
	h := testHost("darwin", nil, bundled)
	var runs atomic.Int32
	var gotArgs []string
	h.run = func(_ context.Context, path string, args ...string) ([]byte, error) {
		runs.Add(1)
		gotArgs = append([]string{path}, args...)
		return []byte(`{"access":"denied"}` + "\n"), nil
	}
	now := time.Now()
	h.now = func() time.Time { return now }

	for i := 0; i < 3; i++ {
		status, err := h.Status(context.Background())
		if err != nil || status.Access != AccessDenied {
			t.Fatalf("Status = %+v, %v", status, err)
		}
	}
	if runs.Load() != 1 || strings.Join(gotArgs, " ") != bundled+" status" {
		t.Fatalf("runs=%d args=%v, want one status run", runs.Load(), gotArgs)
	}
	now = now.Add(statusTTL + time.Millisecond)
	if _, err := h.Status(context.Background()); err != nil || runs.Load() != 2 {
		t.Fatalf("after the answer aged out: runs=%d err=%v", runs.Load(), err)
	}
}

func TestHost_StatusOfABrokenHelperIsUnavailable(t *testing.T) {
	cases := map[string]func(context.Context, string, ...string) ([]byte, error){
		"crashed":       func(context.Context, string, ...string) ([]byte, error) { return nil, errors.New("signal: abort trap") },
		"not json":      func(context.Context, string, ...string) ([]byte, error) { return []byte("hello"), nil },
		"unknown state": func(context.Context, string, ...string) ([]byte, error) { return []byte(`{"access":"maybe"}`), nil },
		"too slow": func(ctx context.Context, _ string, _ ...string) ([]byte, error) {
			<-ctx.Done()
			return nil, ctx.Err()
		},
	}
	for name, run := range cases {
		t.Run(name, func(t *testing.T) {
			h := testHost("darwin", nil, bundled)
			h.run = run
			ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
			defer cancel()
			var unavailable *UnavailableError
			if _, err := h.Status(ctx); !errors.As(err, &unavailable) {
				t.Fatalf("err=%v, want UnavailableError", err)
			}
		})
	}

	var unavailable *UnavailableError
	if _, err := testHost("linux", nil).Status(context.Background()); !errors.As(err, &unavailable) || unavailable.Reason != ReasonNotMac {
		t.Fatalf("no helper: err=%v", err)
	}
}

func TestHost_RequestAccessSharesOneRequestAndRefreshesTheState(t *testing.T) {
	h := testHost("darwin", nil, bundled)
	var requests, statuses atomic.Int32
	release := make(chan struct{})
	h.run = func(_ context.Context, _ string, args ...string) ([]byte, error) {
		switch args[0] {
		case CommandRequestAccess:
			requests.Add(1)
			if strings.Join(args[1:], " ") != "-timeout 1m0s" {
				t.Errorf("request-access args = %v", args)
			}
			<-release
			return []byte(`{"access":"allowed"}`), nil
		default:
			statuses.Add(1)
			if requests.Load() == 0 {
				return []byte(`{"access":"not_asked"}`), nil
			}
			return []byte(`{"access":"allowed"}`), nil
		}
	}
	if status, _ := h.Status(context.Background()); status.Access != AccessNotAsked {
		t.Fatalf("before: %+v", status)
	}

	var wg sync.WaitGroup
	results := make([]Status, 3)
	for i := range results {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			results[i], _ = h.RequestAccess(context.Background())
		}(i)
	}
	// Give the callers time to join the one request before it answers.
	time.Sleep(50 * time.Millisecond)
	close(release)
	wg.Wait()
	if requests.Load() != 1 {
		t.Fatalf("%d request-access runs; one press must show one dialog", requests.Load())
	}
	for i, r := range results {
		if r.Access != AccessAllowed {
			t.Fatalf("caller %d got %+v", i, r)
		}
	}
	// The cached "not asked" was dropped: the next Status reads afresh.
	if status, _ := h.Status(context.Background()); status.Access != AccessAllowed || statuses.Load() != 2 {
		t.Fatalf("after: %+v, %d status runs", status, statuses.Load())
	}
}

func TestHost_RequestAccessOutlivesTheCallerThatLeft(t *testing.T) {
	h := testHost("darwin", nil, bundled)
	answered := make(chan struct{})
	release := make(chan struct{})
	h.run = func(ctx context.Context, _ string, _ ...string) ([]byte, error) {
		<-release
		if ctx.Err() != nil {
			t.Error("the request was cancelled when its caller left")
		}
		close(answered)
		return []byte(`{"access":"denied"}`), nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := h.RequestAccess(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("a caller that left gets its own ctx error, got %v", err)
	}
	close(release)
	<-answered
}
