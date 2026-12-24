package devicehttp

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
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
// is at address.
func localHandler(t *testing.T, memoryGB int64, address string) *Handler {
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
	h.SetLocalPrograms(factory)
	return h
}

func ask(t *testing.T, serve http.HandlerFunc, method, body string, into any) int {
	t.Helper()
	w := httptest.NewRecorder()
	serve(w, httptest.NewRequest(method, "/", strings.NewReader(body)))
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
	ask(t, h.ModelDownload, http.MethodPost, `{"model":"evil:1b","name":"evil:1b"}`, &now)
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

func TestDownloadRefusedUnderTheMemoryLine(t *testing.T) {
	h := localHandler(t, 4, "http://127.0.0.1:1")
	if code := ask(t, h.ModelDownload, http.MethodPost, "", nil); code != http.StatusConflict {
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
