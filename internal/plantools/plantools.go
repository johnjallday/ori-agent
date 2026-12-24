// Package plantools finds the command-line tools that run on a plan the person
// already pays for: Codex on ChatGPT, and Claude Code on Claude.
//
// It holds the one rule for what counts as found. Ori registers these tools by
// it at start, and the "I already pay for ChatGPT or Claude" choice looks by it
// while Ori runs, so a restart never changes the answer.
package plantools

import (
	"context"
	"errors"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/authdiscovery"
	"github.com/johnjallday/ori-agent/internal/environ"
	"github.com/johnjallday/ori-agent/internal/llm"
)

// The provider names of the two tools.
const (
	Codex      = "codex"
	ClaudeCode = "claude_code"
)

// State is what a look says about one tool. It is all a look says: never a
// token, an account, a path or a command's output.
type State string

const (
	// Found: installed, and signed in on a plan.
	Found State = "found"
	// NotInstalled: the tool is in no folder Ori searches.
	NotInstalled State = "not_installed"
	// NotSignedIn: installed, with no sign-in.
	NotSignedIn State = "not_signed_in"
	// Unreadable: installed, but whether it is signed in could not be read (the
	// Keychain is locked, the macOS dialog was refused, or time ran out).
	Unreadable State = "unreadable"
	// APIKey: signed in with an API key, which is billed by use and is no plan.
	APIKey State = "api_key"
)

// Result is one tool's state.
type Result struct {
	Provider string `json:"provider"`
	State    State  `json:"state"`
}

// lookLimit ends a look, its wait for another look included. It is long enough
// for a person to answer the dialog macOS may show before it lets Ori read
// another program's Keychain entry.
const lookLimit = 25 * time.Second

// Finder looks for the tools. It only reads: it never refreshes, exchanges,
// writes or copies a sign-in.
type Finder struct {
	// One look at a time, so two never ask for the Keychain at once.
	turn       chan struct{}
	limit      time.Duration
	expandPath func()
	lookPath   func(string) (string, error)
	codex      func(context.Context) (authdiscovery.CodexLoginStatus, error)
	claude     func(context.Context) (authdiscovery.ClaudeOauth, error)
	claudeKey  func(context.Context) bool
}

// Sources replaces what a Finder reads, for tests. A nil field finds nothing.
type Sources struct {
	LookPath func(string) (string, error)
	Codex    func(context.Context) (authdiscovery.CodexLoginStatus, error)
	Claude   func(context.Context) (authdiscovery.ClaudeOauth, error)
	// ClaudeKey says whether Claude Code holds an API key of its own.
	ClaudeKey func(context.Context) bool
}

// New returns a Finder that reads this computer.
func New() *Finder {
	return &Finder{
		turn:  make(chan struct{}, 1),
		limit: lookLimit,
		// A tool installed since Ori started can be in a folder that did not
		// exist then, and that PATH therefore leaves out.
		expandPath: environ.ExpandPath,
		lookPath:   exec.LookPath,
		codex: func(ctx context.Context) (authdiscovery.CodexLoginStatus, error) {
			return authdiscovery.ReadCodexLoginStatus(ctx, authdiscovery.CodexHome())
		},
		claude:    authdiscovery.ReadClaudeLogin,
		claudeKey: authdiscovery.ClaudeHasAPIKeyLogin,
	}
}

// NewAtStart is New for the start, which has read the Codex sign-in already:
// codex answers from that reading, so macOS is not asked for it twice.
func NewAtStart(codex func(context.Context) (authdiscovery.CodexLoginStatus, error)) *Finder {
	f := New()
	f.codex = codex
	return f
}

// NewWithSources returns a Finder that reads only what a test gives it.
func NewWithSources(s Sources) *Finder {
	f := &Finder{
		turn: make(chan struct{}, 1), limit: lookLimit, expandPath: func() {},
		lookPath: s.LookPath, codex: s.Codex, claude: s.Claude, claudeKey: s.ClaudeKey,
	}
	if f.claudeKey == nil {
		f.claudeKey = func(context.Context) bool { return false }
	}
	if f.lookPath == nil {
		f.lookPath = func(string) (string, error) { return "", exec.ErrNotFound }
	}
	if f.codex == nil {
		f.codex = func(context.Context) (authdiscovery.CodexLoginStatus, error) {
			return authdiscovery.CodexLoginStatus{}, nil
		}
	}
	if f.claude == nil {
		f.claude = func(context.Context) (authdiscovery.ClaudeOauth, error) {
			return authdiscovery.ClaudeOauth{}, authdiscovery.ErrNoClaudeLogin
		}
	}
	return f
}

// Look answers for the named tools, or for both when none is named.
func (f *Finder) Look(ctx context.Context, providers ...string) []Result {
	if len(providers) == 0 {
		providers = []string{Codex, ClaudeCode}
	}
	ctx, cancel := context.WithTimeout(ctx, f.limit)
	defer cancel()
	results := make([]Result, len(providers))
	select {
	case f.turn <- struct{}{}:
		defer func() { <-f.turn }()
	case <-ctx.Done():
		// Another look took all of this one's time.
		for i, provider := range providers {
			results[i] = Result{Provider: provider, State: Unreadable}
		}
		return results
	}
	f.expandPath()
	var wg sync.WaitGroup
	for i, provider := range providers {
		wg.Go(func() {
			results[i] = Result{Provider: provider, State: f.state(ctx, provider)}
		})
	}
	wg.Wait()
	return results
}

func (f *Finder) state(ctx context.Context, provider string) State {
	command := map[string]string{Codex: "codex", ClaudeCode: "claude"}[provider]
	if command == "" {
		return NotInstalled
	}
	// Without the tool its sign-in is no use, so nothing asks to read it.
	if _, err := f.lookPath(command); err != nil {
		return NotInstalled
	}
	if provider == Codex {
		login, err := f.codex(ctx)
		switch {
		case err != nil:
			return Unreadable
		case login.APIKey:
			return APIKey
		case !login.SignedIn:
			return NotSignedIn
		}
		return Found
	}
	oauth, err := f.claude(ctx)
	switch {
	case errors.Is(err, authdiscovery.ErrNoClaudeLogin) || (err == nil && oauth.AccessToken == ""):
		if f.claudeKey(ctx) {
			return APIKey
		}
		return NotSignedIn
	case err != nil:
		return Unreadable
	case strings.HasPrefix(oauth.AccessToken, "sk-ant-api"):
		return APIKey
	}
	return Found
}

// Register makes a found tool an AI Ori can use. One already registered stays
// as it is while its tool is still there.
func Register(factory *llm.Factory, provider string) error {
	if current, err := factory.GetProvider(provider); err == nil && !llm.ToolMissing(current) {
		return nil
	}
	var made llm.Provider
	var err error
	switch provider {
	case Codex:
		made, err = llm.NewCodexProvider()
	case ClaudeCode:
		made, err = llm.NewClaudeCodeProvider()
	default:
		err = errors.New("not a tool that runs on a plan")
	}
	if err != nil {
		return err
	}
	factory.Register(provider, made)
	return nil
}

// GoneMessage says that a tool chosen before is not there now, or "" when
// provider is not one of the tools. An API key is not what it is missing.
func GoneMessage(provider string) string {
	name := map[string]string{Codex: "Codex", ClaudeCode: "Claude Code"}[strings.ToLower(strings.TrimSpace(provider))]
	if name == "" {
		return ""
	}
	return "Ori can’t find " + name + " on this computer now, so nothing was saved."
}
