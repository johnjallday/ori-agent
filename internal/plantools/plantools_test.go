package plantools

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/authdiscovery"
	"github.com/johnjallday/ori-agent/internal/environ"
	"github.com/johnjallday/ori-agent/internal/llm"
)

func installed(names ...string) func(string) (string, error) {
	return func(name string) (string, error) {
		for _, n := range names {
			if n == name {
				return "/tools/" + name, nil
			}
		}
		return "", exec.ErrNotFound
	}
}

func codexLogin(status authdiscovery.CodexLoginStatus, err error) func(context.Context) (authdiscovery.CodexLoginStatus, error) {
	return func(context.Context) (authdiscovery.CodexLoginStatus, error) { return status, err }
}

func claudeLogin(token string, err error) func(context.Context) (authdiscovery.ClaudeOauth, error) {
	return func(context.Context) (authdiscovery.ClaudeOauth, error) {
		return authdiscovery.ClaudeOauth{AccessToken: token}, err
	}
}

func TestLookSaysWhichStateEachToolIsIn(t *testing.T) {
	for _, tt := range []struct {
		name    string
		sources Sources
		want    []State
	}{
		{"neither installed", Sources{}, []State{NotInstalled, NotInstalled}},
		{"installed, not signed in", Sources{LookPath: installed("codex", "claude")}, []State{NotSignedIn, NotSignedIn}},
		{"signed in on a plan", Sources{
			LookPath: installed("codex", "claude"),
			Codex:    codexLogin(authdiscovery.CodexLoginStatus{SignedIn: true}, nil),
			Claude:   claudeLogin("invented", nil),
		}, []State{Found, Found}},
		{"an API key is not a plan", Sources{
			LookPath: installed("codex", "claude"),
			Codex:    codexLogin(authdiscovery.CodexLoginStatus{SignedIn: true, APIKey: true}, nil),
			Claude:   claudeLogin("sk-ant-api-invented", nil),
		}, []State{APIKey, APIKey}},
		{"Claude Code keeps an API key apart from a plan's sign-in", Sources{
			LookPath:  installed("claude"),
			ClaudeKey: func(context.Context) bool { return true },
		}, []State{NotInstalled, APIKey}},
		{"a sign-in that cannot be read is not called absent", Sources{
			LookPath: installed("codex", "claude"),
			Codex:    codexLogin(authdiscovery.CodexLoginStatus{}, errors.New("private")),
			Claude:   claudeLogin("", errors.New("private")),
		}, []State{Unreadable, Unreadable}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got := NewWithSources(tt.sources).Look(context.Background())
			want := []Result{{Codex, tt.want[0]}, {ClaudeCode, tt.want[1]}}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("got %+v, want %+v", got, want)
			}
		})
	}
}

func TestLookReadsNoSignInWithoutTheTool(t *testing.T) {
	finder := NewWithSources(Sources{
		Codex: func(context.Context) (authdiscovery.CodexLoginStatus, error) {
			t.Error("read the Codex sign-in")
			return authdiscovery.CodexLoginStatus{}, nil
		},
		Claude: func(context.Context) (authdiscovery.ClaudeOauth, error) {
			t.Error("read the Claude Code sign-in")
			return authdiscovery.ClaudeOauth{}, nil
		},
	})
	finder.Look(context.Background())
}

func TestLookEndsWithinItsLimit(t *testing.T) {
	finder := NewWithSources(Sources{
		LookPath: installed("codex"),
		Codex: func(ctx context.Context) (authdiscovery.CodexLoginStatus, error) {
			<-ctx.Done()
			return authdiscovery.CodexLoginStatus{}, ctx.Err()
		},
	})
	finder.limit = 20 * time.Millisecond
	if got := finder.Look(context.Background(), Codex); got[0].State != Unreadable {
		t.Fatalf("got %+v", got)
	}
}

// The limit covers the wait for another look too.
func TestALookThatNeverGetsItsTurnStillEnds(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	finder := NewWithSources(Sources{
		LookPath: installed("codex"),
		Codex: func(context.Context) (authdiscovery.CodexLoginStatus, error) {
			close(entered)
			<-release
			return authdiscovery.CodexLoginStatus{SignedIn: true}, nil
		},
	})
	first := make(chan []Result, 1)
	go func() { first <- finder.Look(context.Background(), Codex) }()
	<-entered
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if got := finder.Look(ctx, Codex); got[0].State != Unreadable {
		t.Fatalf("got %+v", got)
	}
	close(release)
	if got := <-first; got[0].State != Found {
		t.Fatalf("the first look: %+v", got)
	}
}

func TestLooksNeverOverlap(t *testing.T) {
	var running, most atomic.Int32
	finder := NewWithSources(Sources{
		LookPath: installed("codex"),
		Codex: func(context.Context) (authdiscovery.CodexLoginStatus, error) {
			if now := running.Add(1); now > most.Load() {
				most.Store(now)
			}
			time.Sleep(5 * time.Millisecond)
			running.Add(-1)
			return authdiscovery.CodexLoginStatus{}, nil
		},
	})
	done := make(chan struct{})
	for range 4 {
		go func() { finder.Look(context.Background(), Codex); done <- struct{}{} }()
	}
	for range 4 {
		<-done
	}
	if most.Load() != 1 {
		t.Fatalf("%d looks ran at once", most.Load())
	}
}

// The folder both installers use may not exist when Ori starts. A look finds a
// tool put there since, and so does a restart.
func TestLookFindsAToolInstalledSinceStart(t *testing.T) {
	home := t.TempDir()
	empty := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("PATH", empty)
	environ.ExpandPath()

	// Only the invented home may answer: this computer can have a real tool in
	// one of the shared folders ExpandPath adds.
	inHome := func(name string) (string, error) {
		for _, dir := range filepath.SplitList(os.Getenv("PATH")) {
			if strings.HasPrefix(dir, home) {
				return exec.LookPath(filepath.Join(dir, name))
			}
		}
		return "", exec.ErrNotFound
	}
	finder := NewWithSources(Sources{LookPath: inHome, Claude: claudeLogin("invented", nil)})
	finder.expandPath = environ.ExpandPath
	if got := finder.Look(context.Background(), ClaudeCode); got[0].State != NotInstalled {
		t.Fatalf("before the install: %+v", got)
	}

	bin := filepath.Join(home, ".local", "bin")
	if err := os.MkdirAll(bin, 0o750); err != nil {
		t.Fatal(err)
	}
	// #nosec G306 -- a stand-in for an installed tool has to be executable.
	if err := os.WriteFile(filepath.Join(bin, "claude"), []byte("#!/bin/sh\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if got := finder.Look(context.Background(), ClaudeCode); got[0].State != Found {
			t.Fatalf("after the install: %+v", got)
		}
	}
	if n := strings.Count(os.Getenv("PATH"), bin); n != 1 {
		t.Fatalf("PATH names the folder %d times", n)
	}
}

func TestRegisterReplacesOnlyAToolThatHasGone(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	tool := filepath.Join(dir, "codex")
	write := func() {
		t.Helper()
		// #nosec G306 -- a stand-in for an installed tool has to be executable.
		if err := os.WriteFile(tool, []byte("#!/bin/sh\n"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	factory := llm.NewFactory()
	if err := Register(factory, Codex); err == nil || factory.HasProvider(Codex) {
		t.Fatal("registered a tool that is not there")
	}
	write()
	if err := Register(factory, Codex); err != nil {
		t.Fatal(err)
	}
	first, _ := factory.GetProvider(Codex)
	if err := Register(factory, Codex); err != nil {
		t.Fatal(err)
	}
	if again, _ := factory.GetProvider(Codex); again != first {
		t.Fatal("a working provider was replaced")
	}
	if err := os.Remove(tool); err != nil {
		t.Fatal(err)
	}
	if !llm.ToolMissing(first) {
		t.Fatal("the tool went and nobody noticed")
	}
	write()
	if llm.ToolMissing(first) {
		t.Fatal("a tool put back is there again")
	}
	if err := Register(factory, "openai"); err == nil {
		t.Fatal("registered something that runs on no plan")
	}
}

func TestGoneMessageNeverAsksForAKey(t *testing.T) {
	for _, provider := range []string{Codex, ClaudeCode} {
		if message := GoneMessage(provider); message == "" || strings.Contains(strings.ToLower(message), "key") {
			t.Fatalf("%s: %q", provider, message)
		}
	}
	if GoneMessage("openai") != "" {
		t.Fatal("OpenAI is connected with a key")
	}
}
