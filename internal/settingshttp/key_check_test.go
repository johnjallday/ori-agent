package settingshttp

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/client"
	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/vault"
)

func acceptEveryKey(context.Context, string, string, string) keyVerdict { return keyAccepted }

// The bodies are what each provider really answered to a made-up key.
func TestKeyWasRefused(t *testing.T) {
	for name, tc := range map[string]struct {
		status int
		body   string
		want   bool
	}{
		"openai wrong key":      {401, `{"error":{"message":"Incorrect API key provided","code":"invalid_api_key"}}`, true},
		"openai narrow key":     {401, `{"error":{"message":"You have insufficient permissions for this operation. Missing scopes: api.model.read."}}`, false},
		"anthropic wrong key":   {401, `{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}`, true},
		"gemini wrong key":      {400, `{"error":{"code":400,"status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}`, true},
		"gemini other bad call": {400, `{"error":{"code":400,"status":"FAILED_PRECONDITION"}}`, false},
		"no permission":         {403, `{}`, false},
		"no such path":          {404, `not found`, false},
		"too many requests":     {429, `{}`, false},
		"provider down":         {503, `{}`, false},
	} {
		if got := keyWasRefused(tc.status, []byte(tc.body)); got != tc.want {
			t.Errorf("%s: refused = %v, want %v", name, got, tc.want)
		}
	}
}

// A key for a whole organization works only on requests that name a workspace.
func TestCheckProviderKey_OrganizationKeyNamesItsWorkspace(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("anthropic-workspace-id") == "" {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"type":"error","error":{"type":"invalid_request_error","message":"API key is not scoped to a workspace, must include anthropic-workspace-id"}}`)
		}
	}))
	defer server.Close()
	t.Setenv("ANTHROPIC_BASE_URL", server.URL)
	if got := checkProviderKey(t.Context(), "claude", "made-up", "wrkspc_1"); got != keyAccepted {
		t.Errorf("with its workspace = %v, want accepted", got)
	}
	if got := checkProviderKey(t.Context(), "claude", "made-up", ""); got != keyNeedsWorkspace {
		t.Errorf("without one = %v, want needs workspace", got)
	}
}

func TestCheckProviderKey(t *testing.T) {
	var seen *http.Request
	status := http.StatusOK
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = r
		if status == http.StatusFound {
			w.Header().Set("Location", "/elsewhere")
		}
		w.WriteHeader(status)
	}))
	defer server.Close()
	t.Setenv("OPENAI_BASE_URL", server.URL+"/v1/")
	t.Setenv("ANTHROPIC_BASE_URL", server.URL)

	if got := checkProviderKey(t.Context(), "openai", " made-up ", ""); got != keyAccepted {
		t.Fatalf("a 200 = %v, want accepted", got)
	}
	if seen.URL.String() != "/v1/models" || seen.Header.Get("Authorization") != "Bearer made-up" {
		t.Fatalf("OpenAI was asked %s", seen.URL)
	}
	status = http.StatusUnauthorized
	if got := checkProviderKey(t.Context(), "claude", "made-up", ""); got != keyRefused {
		t.Fatalf("a 401 = %v, want refused", got)
	}
	if seen.URL.Path != "/v1/models" || seen.Header.Get("x-api-key") != "made-up" || strings.Contains(seen.URL.String(), "made-up") {
		t.Fatalf("Anthropic was asked %s", seen.URL)
	}
	// A redirect is not followed: it would take the key somewhere else.
	status = http.StatusFound
	if got := checkProviderKey(t.Context(), "claude", "made-up", ""); got != keyUnchecked || seen.URL.Path != "/v1/models" {
		t.Fatalf("a redirect = %v at %s", got, seen.URL.Path)
	}
	server.Close()
	if got := checkProviderKey(t.Context(), "openai", "made-up", ""); got != keyUnchecked {
		t.Fatalf("an unreachable provider = %v, want unchecked", got)
	}
	if got := checkProviderKey(t.Context(), "openai", "made up", ""); got != keyRefused {
		t.Fatalf("a key that cannot be sent = %v, want refused", got)
	}
}

func TestAPIKeyHandler_ARefusedKeyLeavesNothingBehind(t *testing.T) {
	manager := config.NewManagerWithSecretStore(filepath.Join(t.TempDir(), "settings.json"), vault.NewMemorySecretStore())
	_ = manager.Load()
	factory := llm.NewFactory()
	handler := NewHandler(nil, manager, client.NewFactory(""), factory)
	verdict := map[string]keyVerdict{"openai": keyAccepted, "claude": keyRefused, "gemini": keyUnchecked}
	handler.checkKey = func(_ context.Context, provider, _, _ string) keyVerdict { return verdict[provider] }
	post := func(body string) (int, string) {
		rec := httptest.NewRecorder()
		handler.APIKeyHandler(rec, httptest.NewRequest(http.MethodPost, "/api/api-key", strings.NewReader(body)))
		raw, _ := io.ReadAll(rec.Body)
		return rec.Code, string(raw)
	}

	const good = "sk-test1234567890abcdefghijklmnopqrstuvwxyz"
	// One refused key stops the whole save, the good key beside it included.
	code, body := post(`{"openai_api_key":"` + good + `","anthropic_api_key":"sk-ant-made-up"}`)
	var refusal keyRefusal
	if err := json.Unmarshal([]byte(body), &refusal); err != nil {
		t.Fatal(err)
	}
	if code != http.StatusBadRequest || refusal.Code != "key_refused" || refusal.Provider != "claude" ||
		!strings.HasPrefix(refusal.Error, "Anthropic did not accept that key") || strings.Contains(body, "made-up") {
		t.Fatalf("refusal = %d %s", code, body)
	}
	if manager.GetAPIKey() == good || manager.GetAnthropicAPIKey() == "sk-ant-made-up" {
		t.Fatal("a refused save stored a key")
	}
	for _, name := range []string{"openai", "claude"} {
		if _, err := factory.GetProvider(name); err == nil {
			t.Fatalf("%s reads as connected after a refused save", name)
		}
	}

	// A provider that could not be asked is not a wrong key: saved, and said so.
	code, body = post(`{"gemini_api_key":"gemini-made-up"}`)
	if code != http.StatusOK || !strings.Contains(body, `"unchecked":["gemini"]`) || manager.GetGeminiAPIKey() != "gemini-made-up" {
		t.Fatalf("an unchecked key = %d %s", code, body)
	}
}

func TestProvidersHandler_ALocalServerThatDoesNotAnswerIsNotReady(t *testing.T) {
	running := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, `{"models":[{"name":"llama3.2"}]}`)
	}))
	defer running.Close()
	stopped := httptest.NewServer(http.NotFoundHandler())
	stopped.Close()

	factory := llm.NewFactory()
	factory.Register("ollama", llm.NewOllamaProvider(llm.ProviderConfig{BaseURL: running.URL}))
	factory.Register("lmstudio", llm.NewLMStudioProvider(llm.ProviderConfig{BaseURL: stopped.URL}))
	factory.Register("claude", llm.NewClaudeProvider(llm.ProviderConfig{APIKey: "made-up"}))
	handler := NewHandler(nil, config.NewManager(filepath.Join(t.TempDir(), "settings.json")), client.NewFactory(""), factory)
	rec := httptest.NewRecorder()
	handler.ProvidersHandler(rec, httptest.NewRequest(http.MethodGet, "/api/providers", nil))
	var body struct {
		Providers []ProviderInfo `json:"providers"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	got := map[string][2]bool{}
	for _, provider := range body.Providers {
		got[provider.Name] = [2]bool{provider.Available, provider.Ready}
	}
	for name, want := range map[string][2]bool{
		"ollama": {true, true}, "lmstudio": {true, false}, "claude": {true, true}, "openai": {false, false},
	} {
		if got[name] != want {
			t.Errorf("%s available, ready = %v, want %v", name, got[name], want)
		}
	}
}
