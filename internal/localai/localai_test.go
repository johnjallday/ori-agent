package localai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
)

const model = "qwen3.5:4b"

// fakeOllama answers /api/tags with its models and /api/pull with pull.
type fakeOllama struct {
	*httptest.Server
	mu     sync.Mutex
	models []string
	pulls  []string // the body of each pull
	paths  []string
	pull   func(w http.ResponseWriter, r *http.Request, n int)
}

func newFakeOllama(t *testing.T, models ...string) *fakeOllama {
	t.Helper()
	f := &fakeOllama{models: models}
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.paths = append(f.paths, r.Method+" "+r.URL.Path)
		if r.URL.Path == "/api/tags" {
			type entry struct {
				Name string `json:"name"`
			}
			list := []entry{}
			for _, name := range f.models {
				list = append(list, entry{name})
			}
			f.mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"models": list})
			return
		}
		body, _ := io.ReadAll(r.Body)
		f.pulls = append(f.pulls, string(body))
		n := len(f.pulls)
		f.mu.Unlock()
		f.pull(w, r, n)
	}))
	t.Cleanup(f.Close)
	return f
}

func (f *fakeOllama) add(name string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.models = append(f.models, name)
}

func say(w http.ResponseWriter, lines ...string) {
	for _, line := range lines {
		_, _ = fmt.Fprintln(w, line)
	}
	w.(http.Flusher).Flush()
}

// closedPort is an address nothing answers on.
func closedPort(t *testing.T) string {
	t.Helper()
	server := httptest.NewServer(http.NotFoundHandler())
	server.Close()
	return server.URL
}

func finderFor(t *testing.T, ollama, lmStudio, mlx string) *Finder {
	t.Helper()
	factory := llm.NewFactory()
	factory.Register("ollama", llm.NewOllamaProvider(llm.ProviderConfig{BaseURL: ollama}))
	factory.Register("lmstudio", llm.NewLMStudioProvider(llm.ProviderConfig{BaseURL: lmStudio}))
	factory.Register("mlx_lm", llm.NewMLXLMProvider(llm.ProviderConfig{BaseURL: mlx}))
	finder := NewFinder(factory)
	finder.goos = "darwin"
	finder.appDirs = []string{t.TempDir()}
	finder.lookPath = func(string) (string, error) { return "", errors.New("not found") }
	return finder
}

func waitFor(t *testing.T, d *Downloader, state DownloadState) Progress {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(2 * time.Millisecond) {
		if now := d.Progress(); now.State == state {
			return now
		}
	}
	t.Fatalf("still %+v, want %s", d.Progress(), state)
	return Progress{}
}

func TestLookAsksTheProvidersOwnAddresses(t *testing.T) {
	ollama := newFakeOllama(t, "one", "nomic-embed-text:latest", "two")
	// Only a model for search: nothing that can answer.
	lmStudio := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, `{"data":[{"id":"text-embedding-nomic-embed-text-v1.5"}]}`)
	}))
	defer lmStudio.Close()
	finder := finderFor(t, ollama.URL, lmStudio.URL, closedPort(t))
	got := map[string]Program{}
	for _, program := range finder.Look(t.Context()) {
		got[program.Provider] = program
	}
	want := map[string]Program{
		"ollama":   {Provider: "ollama", State: Ready, Models: []string{"one", "two"}},
		"lmstudio": {Provider: "lmstudio", State: Empty, Models: []string{}},
		"mlx_lm":   {Provider: "mlx_lm", State: Unknown, Models: []string{}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v, want %+v", got, want)
	}
}

func TestLookTellsClosedFromAbsent(t *testing.T) {
	down := closedPort(t)
	app := func(name string) func(*testing.T, *Finder) {
		return func(t *testing.T, f *Finder) {
			if err := os.Mkdir(filepath.Join(f.appDirs[0], name), 0o755); err != nil {
				t.Fatal(err)
			}
		}
	}
	command := func(_ *testing.T, f *Finder) {
		f.lookPath = func(string) (string, error) { return "/opt/homebrew/bin/ollama", nil }
	}
	tests := []struct {
		name, provider, goos string
		here                 func(*testing.T, *Finder)
		state                State
		canOpen              bool
	}{
		{"Ollama's app", "ollama", "darwin", app("Ollama.app"), Closed, true},
		{"Ollama as a command only", "ollama", "darwin", command, Closed, false},
		{"no Ollama", "ollama", "darwin", nil, Absent, false},
		{"LM Studio's app", "lmstudio", "darwin", app("LM Studio.app"), Closed, true},
		{"no LM Studio", "lmstudio", "darwin", nil, Absent, false},
		{"MLX-LM has no app", "mlx_lm", "darwin", nil, Unknown, false},
		{"Windows claims no absence", "ollama", "windows", nil, Unknown, false},
		{"Linux finds the command", "ollama", "linux", command, Closed, false},
		{"Linux cannot see LM Studio", "lmstudio", "linux", nil, Unknown, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			finder := finderFor(t, down, down, down)
			finder.goos = tt.goos
			if tt.here != nil {
				tt.here(t, finder)
			}
			got := finder.LookAt(context.Background(), tt.provider)
			if got.State != tt.state || got.CanOpen != tt.canOpen {
				t.Fatalf("got %s, can open %v", got.State, got.CanOpen)
			}
		})
	}
}

func TestDownloadCountsEveryPartAndEndsWithTheModelListed(t *testing.T) {
	ollama := newFakeOllama(t)
	finder := finderFor(t, ollama.URL, closedPort(t), closedPort(t))
	if state := finder.LookAt(t.Context(), Ollama).State; state != Empty {
		t.Fatalf("before: %s", state)
	}
	finish := make(chan struct{})
	ollama.pull = func(w http.ResponseWriter, _ *http.Request, _ int) {
		say(w, `{"status":"pulling manifest"}`,
			`{"status":"pulling a","digest":"sha256:a","total":100,"completed":100}`,
			`not json`,
			`{"status":"pulling b","digest":"sha256:b","total":50}`,
			`{"status":"pulling b","digest":"sha256:b","total":50,"completed":20}`)
		<-finish
		ollama.add(model)
		say(w, `{"status":"success"}`)
	}
	d := NewDownloader(finder)
	if state := d.Progress().State; state != Idle {
		t.Fatalf("at first: %s", state)
	}
	d.Start(model, model)
	deadline := time.Now().Add(5 * time.Second)
	for d.Progress().Completed != 120 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if now := d.Progress(); now.Completed != 120 || now.Total != 150 || now.State != Downloading {
		t.Fatalf("part way: %+v", now)
	}
	close(finish)
	if now := waitFor(t, d, Done); now.Completed != 150 || now.Model != model {
		t.Fatalf("done: %+v", now)
	}
	// The provider's own kept list has it at once: the cards are read next.
	provider, _ := finder.factory.GetProvider(Ollama)
	if models, ok := llm.ListModels(provider); !ok || !reflect.DeepEqual(models, []string{model}) {
		t.Fatalf("listed %v, %v", models, ok)
	}
	if want := []string{`{"model":"qwen3.5:4b","stream":true}`}; !reflect.DeepEqual(ollama.pulls, want) {
		t.Fatalf("asked %v", ollama.pulls)
	}
	for _, path := range ollama.paths {
		if path != "GET /api/tags" && path != "POST /api/pull" {
			t.Fatalf("Ori also asked Ollama for %s", path)
		}
	}
}

func TestDownloadOfAModelThatIsThereAlready(t *testing.T) {
	ollama := newFakeOllama(t, model)
	ollama.pull = func(w http.ResponseWriter, _ *http.Request, _ int) {
		say(w, `{"status":"pulling manifest"}`, `{"status":"success"}`)
	}
	d := NewDownloader(finderFor(t, ollama.URL, closedPort(t), closedPort(t)))
	if now, ok := d.Start(model, model); !ok || now.State != Downloading {
		t.Fatalf("at the press: %+v", now)
	}
	waitFor(t, d, Done)
}

func TestDownloadStopsAndGoesOn(t *testing.T) {
	ollama := newFakeOllama(t)
	stopped := make(chan struct{})
	release := make(chan struct{})
	ollama.pull = func(w http.ResponseWriter, r *http.Request, n int) {
		if n == 1 {
			say(w, `{"status":"p","digest":"sha256:model","total":100,"completed":60}`)
			<-r.Context().Done()
			close(stopped)
			return
		}
		<-release
		ollama.add(model)
		say(w, `{"status":"success"}`)
	}
	d := NewDownloader(finderFor(t, ollama.URL, closedPort(t), closedPort(t)))
	if now := d.Stop(); now.State != Idle {
		t.Fatalf("Stop with nothing running: %+v", now)
	}
	const newer = "another:1b"
	for _, shown := range []string{"", newer} {
		if now, ok := d.Start(shown, model); ok || now.State != Idle {
			t.Fatalf("a page that showed %q: %+v", shown, now)
		}
	}
	d.Start(model, model)
	for deadline := time.Now().Add(5 * time.Second); d.Progress().Completed != 60 && time.Now().Before(deadline); {
		time.Sleep(time.Millisecond)
	}
	// A second press joins the one that runs, unless its page showed another.
	if now, ok := d.Start(model, newer); !ok || now.Model != model {
		t.Fatalf("second start: %+v", now)
	}
	if now, ok := d.Start(newer, newer); ok || now.Model != model {
		t.Fatalf("a press on another model: %+v", now)
	}
	for range 2 {
		if now := d.Stop(); now.State != Stopped || now.Completed != 60 || now.Total != 100 {
			t.Fatalf("stop: %+v", now)
		}
	}
	select {
	case <-stopped:
	case <-time.After(5 * time.Second):
		t.Fatal("Ollama was not told to stop")
	}
	// The suggestion changed meanwhile, or is gone. Continue goes on with what
	// was stopped.
	if now, ok := d.Start(model, newer); !ok || now.State != Downloading || now.Model != model || now.Completed != 60 {
		t.Fatalf("go on: %+v", now)
	}
	close(release)
	waitFor(t, d, Done)
	if len(ollama.pulls) != 2 {
		t.Fatalf("%d pulls", len(ollama.pulls))
	}
}

func TestDownloadSaysWhyItFailed(t *testing.T) {
	line := func(text string) func(http.ResponseWriter, *http.Request, int) {
		return func(w http.ResponseWriter, _ *http.Request, _ int) {
			say(w, `{"status":"p","digest":"sha256:model","total":100,"completed":60}`, text)
		}
	}
	tests := []struct {
		name   string
		pull   func(http.ResponseWriter, *http.Request, int)
		reason string
	}{
		{"no network", line(`{"error":"max retries exceeded: dial tcp: lookup registry.ollama.ai: no such host"}`), ReasonNetwork},
		{"disk full", line(`{"error":"write /models/blobs/x: no space left on device"}`), ReasonSpace},
		{"an old Ollama", line(`{"error":"pull model manifest: 412: The model you are pulling requires a newer version of Ollama."}`), ReasonOld},
		{"something else", line(`{"error":"file does not exist"}`), ReasonOther},
		{"Ollama quits", func(w http.ResponseWriter, _ *http.Request, _ int) {
			say(w, `{"status":"p","digest":"sha256:model","total":100,"completed":60}`)
			panic(http.ErrAbortHandler)
		}, ReasonClosed},
		{"done and not listed", line(`{"status":"success"}`), ReasonOther},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ollama := newFakeOllama(t)
			ollama.pull = tt.pull
			d := NewDownloader(finderFor(t, ollama.URL, closedPort(t), closedPort(t)))
			d.Start(model, model)
			if now := waitFor(t, d, Failed); now.Reason != tt.reason || now.Completed != 60 {
				t.Fatalf("got %+v", now)
			}
		})
	}
	t.Run("Ollama is closed", func(t *testing.T) {
		down := closedPort(t)
		d := NewDownloader(finderFor(t, down, down, down))
		d.Start(model, model)
		if now := waitFor(t, d, Failed); now.Reason != ReasonClosed {
			t.Fatalf("got %+v", now)
		}
	})
}
