package devicehttp

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/device"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/localai"
	"github.com/johnjallday/ori-agent/internal/onboarding"
	"github.com/johnjallday/ori-agent/internal/types"
)

// localHandler is a handler on a computer with that much memory, whose Ollama
// is at address, and that must not ask GitHub.
func localHandler(t *testing.T, memoryGB int64, address string) *Handler {
	t.Helper()
	return localHandlerWith(t, memoryGB, address, func(r *http.Request) (*http.Response, error) {
		t.Errorf("asked %s", r.URL)
		return nil, errors.New("offline")
	})
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func localHandlerWith(t *testing.T, memoryGB int64, address string, github roundTrip) *Handler {
	t.Helper()
	t.Setenv("ORI_NO_DESKTOP_OPEN", "1")
	state, err := json.Marshal(types.AppState{Device: types.DeviceInfo{Detected: true, TotalRAMBytes: memoryGB << 30}})
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "app_state.json")
	if err := os.WriteFile(path, state, 0o600); err != nil {
		t.Fatal(err)
	}
	manager := onboarding.NewManager(path)
	factory := llm.NewFactory()
	factory.Register("ollama", llm.NewOllamaProvider(llm.ProviderConfig{BaseURL: address}))
	h := NewHandler(manager)
	h.SetLocalPrograms(factory, localai.NewSuggestions(filepath.Dir(path), github))
	return h
}

func ask(t *testing.T, serve http.HandlerFunc, method, body string, into any) int {
	t.Helper()
	return askAt(t, serve, method, "/", body, into)
}

// press is a press on Download or Continue, on a page that names shown.
func press(t *testing.T, h *Handler, shown string, into any) int {
	t.Helper()
	return askAt(t, h.ModelDownload, http.MethodPost, "/?shown="+url.QueryEscape(shown),
		`{"model":"evil:1b","name":"evil:1b"}`, into)
}

func askAt(t *testing.T, serve http.HandlerFunc, method, target, body string, into any) int {
	t.Helper()
	w := httptest.NewRecorder()
	serve(w, httptest.NewRequest(method, target, strings.NewReader(body)))
	if into != nil && w.Code == http.StatusOK {
		if err := json.Unmarshal(w.Body.Bytes(), into); err != nil {
			t.Fatalf("%s: %v", w.Body, err)
		}
	}
	return w.Code
}

func TestLocalAIOfferFollowsTheMemory(t *testing.T) {
	for _, tt := range []struct {
		memoryGB  int64
		known     bool
		memory    string
		suggested bool
	}{{8, true, "8 GB", false}, {16, true, "16 GB", true}, {64, true, "64 GB", true}} {
		var offer LocalAIOffer
		ask(t, localHandler(t, tt.memoryGB, "http://127.0.0.1:1").GetLocalAI, http.MethodGet, "", &offer)
		if offer.MemoryKnown != tt.known || offer.Memory != tt.memory || (offer.Suggested != nil) != tt.suggested {
			t.Errorf("%d GB: %+v", tt.memoryGB, offer)
		}
		if offer.Download.State != localai.Idle {
			t.Errorf("a look at the offer started something: %+v", offer.Download)
		}
	}
}

// An older Ori kept the device as detected and without its memory.
func TestLocalAIOfferReadsMemoryThatWasNeverKept(t *testing.T) {
	h := localHandler(t, 0, "http://127.0.0.1:1")
	var offer LocalAIOffer
	ask(t, h.GetLocalAI, http.MethodGet, "", &offer)
	if real := device.Detect().TotalRAMBytes; offer.MemoryKnown != (real > 0) {
		t.Fatalf("got %+v on a computer with %d bytes", offer, real)
	}
}

func TestDownloadTakesNoNameFromTheRequest(t *testing.T) {
	asked := make(chan string, 1)
	ollama := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/pull" {
			body, _ := io.ReadAll(r.Body)
			asked <- string(body)
			<-r.Context().Done()
		}
	}))
	defer ollama.Close()
	h := localHandler(t, 16, ollama.URL)
	var offer LocalAIOffer
	ask(t, h.GetLocalAI, http.MethodGet, "", &offer)
	var now localai.Progress
	for _, shown := range []string{"", "evil:1b"} {
		if code := press(t, h, shown, nil); code != http.StatusConflict {
			t.Fatalf("a page that shows %q: %d", shown, code)
		}
	}
	press(t, h, offer.Suggested.Name, &now)
	if now.State != localai.Downloading || now.Model != offer.Suggested.Name {
		t.Fatalf("started %+v", now)
	}
	select {
	case body := <-asked:
		if strings.Contains(body, "evil") || !strings.Contains(body, offer.Suggested.Name) {
			t.Fatalf("asked Ollama for %s", body)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Ollama was not asked")
	}
	ask(t, h.ModelDownload, http.MethodDelete, "", &now)
	if now.State != localai.Stopped {
		t.Fatalf("stopped %+v", now)
	}
	var again localai.Progress
	ask(t, h.ModelDownload, http.MethodGet, "", &again)
	if !reflect.DeepEqual(again, now) {
		t.Fatalf("another page sees %+v", again)
	}
}

func github(list string) roundTrip {
	return func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusOK, Request: r, Body: io.NopCloser(strings.NewReader(list))}, nil
	}
}

// A page open since before the list changed still names the old model.
func TestOpeningTheChoiceChangesWhatIsSuggestedEverywhere(t *testing.T) {
	pulls := make(chan string, 4)
	ollama := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/pull" {
			body, _ := io.ReadAll(r.Body)
			pulls <- string(body)
			<-r.Context().Done()
		}
	}))
	defer ollama.Close()
	h := localHandlerWith(t, 16, ollama.URL,
		github(`{"version":1,"models":[{"name":"better:7b","memory_gb":12,"download_gb":5.5}]}`))
	var before, opened, after LocalAIOffer
	ask(t, h.GetLocalAI, http.MethodGet, "", &before)
	if code := ask(t, h.OpenLocalAI, http.MethodGet, "", nil); code != http.StatusMethodNotAllowed {
		t.Fatalf("a GET opens nothing: %d", code)
	}
	ask(t, h.OpenLocalAI, http.MethodPost, "", &opened)
	ask(t, h.GetLocalAI, http.MethodGet, "", &after)
	want := device.LocalModel{Name: "better:7b", MemoryGB: 12, DownloadGB: 5.5}
	if before.Suggested.Name == want.Name || *opened.Suggested != want || *after.Suggested != want {
		t.Fatalf("%+v, then %+v, then %+v", before.Suggested, opened.Suggested, after.Suggested)
	}
	if got := h.buildCapabilities(types.DeviceInfo{TotalRAMBytes: 16 << 30}).RecommendedModels; got[0] != want.Name {
		t.Fatalf("Settings says %v", got)
	}
	if opened.Download.State != localai.Idle || len(pulls) != 0 {
		t.Fatal("opening the choice started a download")
	}
	if code := press(t, h, before.Suggested.Name, nil); code != http.StatusConflict || len(pulls) != 0 {
		t.Fatalf("the page that names %s: %d, %d pulls", before.Suggested.Name, code, len(pulls))
	}
	var now localai.Progress
	press(t, h, want.Name, &now)
	select {
	case body := <-pulls:
		if now.Model != want.Name || body != `{"model":"better:7b","stream":true}` {
			t.Fatalf("asked Ollama for %s, and says %+v", body, now)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Ollama was not asked")
	}
	ask(t, h.ModelDownload, http.MethodDelete, "", nil)
}

func TestAListWithNothingForThisComputerSuggestsNone(t *testing.T) {
	h := localHandlerWith(t, 16, "http://127.0.0.1:1",
		github(`{"version":1,"models":[{"name":"large:70b","memory_gb":64,"download_gb":40}]}`))
	var offer LocalAIOffer
	ask(t, h.OpenLocalAI, http.MethodPost, "", &offer)
	if offer.Suggested != nil || !offer.MemoryKnown {
		t.Fatalf("got %+v", offer)
	}
	if code := press(t, h, device.CarriedLocalModels()[0].Name, nil); code != http.StatusConflict {
		t.Fatalf("a press answered %d", code)
	}
}

func TestDownloadRefusedUnderTheMemoryLine(t *testing.T) {
	h := localHandler(t, 4, "http://127.0.0.1:1")
	if code := press(t, h, device.CarriedLocalModels()[0].Name, nil); code != http.StatusConflict {
		t.Fatalf("answered %d", code)
	}
	if code := ask(t, h.ModelDownload, http.MethodPut, "", nil); code != http.StatusMethodNotAllowed {
		t.Fatalf("PUT answered %d", code)
	}
}

func TestOpenOllama(t *testing.T) {
	h := localHandler(t, 16, "http://127.0.0.1:1")
	var answer struct {
		Opened bool `json:"opened"`
	}
	// ORI_NO_DESKTOP_OPEN: skipped, and said so.
	if code := ask(t, h.OpenOllama, http.MethodPost, "", &answer); code != http.StatusOK || answer.Opened {
		t.Fatalf("skipped: %d %+v", code, answer)
	}
	if code := ask(t, h.OpenOllama, http.MethodGet, "", nil); code != http.StatusMethodNotAllowed {
		t.Fatalf("a GET must open nothing: %d", code)
	}
	opened := ""
	h.local.openApp = func(name string) error { opened = name; return nil }
	t.Setenv("ORI_NO_DESKTOP_OPEN", "")
	ask(t, h.OpenOllama, http.MethodPost, "", &answer)
	if opened != "Ollama" || !answer.Opened {
		t.Fatalf("opened %q, %+v", opened, answer)
	}
	h.local.openApp = func(string) error { return errors.New("no such app") }
	if code := ask(t, h.OpenOllama, http.MethodPost, "", nil); code != http.StatusConflict {
		t.Fatalf("a failure answered %d", code)
	}
}

func TestCapabilitiesNameTheSuggestedModelOrNone(t *testing.T) {
	h := localHandler(t, 16, "")
	some := h.buildCapabilities(types.DeviceInfo{TotalRAMBytes: 16 << 30})
	none := h.buildCapabilities(types.DeviceInfo{TotalRAMBytes: 4 << 30, MemoryTier: "Basic"})
	if len(some.RecommendedModels) != 1 || none.RecommendedModels == nil || len(none.RecommendedModels) != 0 {
		t.Fatalf("got %v and %v", some.RecommendedModels, none.RecommendedModels)
	}
}
