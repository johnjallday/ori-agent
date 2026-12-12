package llm

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestLibraryReviewedDestinationRejectsForwarding(t *testing.T) {
	var forwarded atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { forwarded.Add(1); w.WriteHeader(403) }))
	defer other.Close()
	var requests atomic.Int32
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		http.Redirect(w, r, other.URL, http.StatusTemporaryRedirect)
	}))
	defer proxy.Close()
	t.Setenv("OPENAI_BASE_URL", proxy.URL+"/private/v1")
	cfg := ProviderConfig{BaseURL: proxy.URL + "/private", APIKey: "fixture"}
	for _, p := range []BoundedTextProvider{NewOllamaProvider(cfg), NewOpenAIProvider(cfg), NewGeminiProvider(cfg), NewLMStudioProvider(cfg)} {
		label, pin := ReviewedTextDestination(p)
		if !strings.Contains(label, proxy.URL) || strings.Contains(label, "private") || pin == "" {
			t.Fatal(p.Name(), label)
		}
		before := requests.Load()
		_, err := p.Chat(t.Context(), ChatRequest{Model: "example", Isolated: true, SingleAttempt: true, MaxTokens: 500, ProviderConfiguration: pin, Messages: []Message{NewUserMessage("example")}})
		if err == nil || requests.Load() != before+1 || forwarded.Load() != 0 {
			t.Fatal(p.Name(), err, requests.Load(), forwarded.Load())
		}
	}
}
