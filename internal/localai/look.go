// Package localai looks for the programs that run AI models on this computer
// (Ollama, LM Studio and MLX-LM), and downloads a model into Ollama.
//
// A look only reads: the programs' own addresses, and whether their apps are
// here. A download is the one thing Ori writes into Ollama, and only a model on
// Ori's own list (internal/device).
package localai

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"

	"github.com/johnjallday/ori-agent/internal/environ"
	"github.com/johnjallday/ori-agent/internal/llm"
)

// Ollama is the provider name of the one program Ori sets up with the person.
const Ollama = "ollama"

// State is what a look says about one program.
type State string

const (
	// Ready: it answers and has a model.
	Ready State = "ready"
	// Empty: it answers and has no model.
	Empty State = "empty"
	// Closed: it is on this computer and does not answer.
	Closed State = "closed"
	// Absent: it does not answer, and its app is not where apps are kept.
	Absent State = "absent"
	// Unknown: it does not answer, and Ori cannot tell whether it is here.
	Unknown State = "unknown"
)

// Program is one program and what a look found of it.
type Program struct {
	Provider string   `json:"provider"`
	State    State    `json:"state"`
	Models   []string `json:"models"`
	// CanOpen says Ori can open its app. A program installed as a command
	// only is started by the person.
	CanOpen bool `json:"can_open"`
}

// Finder looks for the programs, at the addresses their providers use.
type Finder struct {
	factory  *llm.Factory
	goos     string
	appDirs  []string
	lookPath func(string) (string, error)
}

// NewFinder returns a Finder that reads this computer.
func NewFinder(factory *llm.Factory) *Finder {
	f := &Finder{
		factory: factory,
		goos:    runtime.GOOS,
		appDirs: []string{"/Applications"},
		lookPath: func(command string) (string, error) {
			// Ori started from the menu bar app has a short PATH, and a folder
			// that did not exist then is not in it.
			environ.ExpandPath()
			return exec.LookPath(command)
		},
	}
	if home, err := os.UserHomeDir(); err == nil {
		f.appDirs = append(f.appDirs, filepath.Join(home, "Applications"))
	}
	return f
}

// Look answers for the three programs, in the order Ori names them.
func (f *Finder) Look(ctx context.Context) []Program {
	names := llm.LocalModelProviderNames()
	programs := make([]Program, len(names))
	var wg sync.WaitGroup
	for i, name := range names {
		wg.Go(func() { programs[i] = f.LookAt(ctx, name) })
	}
	wg.Wait()
	return programs
}

// LookAt answers for one program.
func (f *Finder) LookAt(ctx context.Context, provider string) Program {
	program := Program{Provider: provider, State: Unknown, Models: []string{}}
	if server := f.server(provider); server != nil {
		if models, running := server.LookNow(ctx); running {
			program.State = Empty
			// Models for search cannot answer. Only their names tell them apart:
			// neither program's list says what a model does.
			models = slices.DeleteFunc(models, func(name string) bool {
				return strings.Contains(strings.ToLower(name), "embed")
			})
			if len(models) > 0 {
				program.State, program.Models = Ready, models
			}
			return program
		}
	}
	program.State, program.CanOpen = f.installed(provider)
	return program
}

func (f *Finder) server(provider string) llm.LocalServer {
	registered, err := f.factory.GetProvider(provider)
	if err != nil {
		return nil
	}
	server, _ := registered.(llm.LocalServer)
	return server
}

// installed tells a program that is here and closed from one that is not here.
// Only macOS keeps apps in known folders, so only there does a miss mean
// absent. MLX-LM is a Python package with nothing to look for.
func (f *Finder) installed(provider string) (State, bool) {
	app := map[string]string{Ollama: "Ollama.app", "lmstudio": "LM Studio.app"}[provider]
	if app == "" {
		return Unknown, false
	}
	if f.goos == "darwin" {
		for _, dir := range f.appDirs {
			if info, err := os.Stat(filepath.Join(dir, app)); err == nil && info.IsDir() {
				return Closed, true
			}
		}
	}
	if provider == Ollama {
		if _, err := f.lookPath("ollama"); err == nil {
			return Closed, false
		}
	}
	if f.goos == "darwin" {
		return Absent, false
	}
	return Unknown, false
}
