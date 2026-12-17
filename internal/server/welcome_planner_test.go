package server

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/types"
)

func TestWelcomePlannerUsesOnlyTheManagersReviewedDestinationAndText(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var req struct {
			Model    string
			Messages []struct{ Role, Content string }
			Tools    []json.RawMessage
			Max      int `json:"max_tokens"`
		}
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.Model != "local" || req.Max != 500 || len(req.Tools) != 0 || len(req.Messages) != 2 || req.Messages[0].Role != "system" || req.Messages[0].Content != "interview" || req.Messages[1].Role != "user" || req.Messages[1].Content != "goal" {
			t.Errorf("unexpected disclosure: %+v", req)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"answer"},"finish_reason":"stop"}]}`)
	}))
	defer srv.Close()
	b, id := suggestionLeadWith(t, types.Settings{Provider: "lmstudio", Model: "local", MaxOutputTokens: 500})
	b.llmFactory.Register("lmstudio", llm.NewLMStudioProvider(llm.ProviderConfig{BaseURL: srv.URL}))
	planner := b.welcomePlanner(id, "Avery")
	if planner.Send == nil || planner.Pin == "" || !strings.Contains(planner.Provider, srv.URL) || calls.Load() != 0 {
		t.Fatal("invalid preview or sent prematurely")
	}
	if reply, err := planner.Send(t.Context(), "interview", "goal"); err != nil || reply != "answer" || calls.Load() != 1 {
		t.Fatalf("reply %q: %v", reply, err)
	}
	if b.welcomePlanner(id, "Someone else").Send != nil {
		t.Fatal("used another definition")
	}
	a, _, err := b.workspaceStore.GetWorkspaceAgent(id, "Avery")
	if err != nil {
		t.Fatal(err)
	}
	a.Status = types.AgentStatusDisabled
	if b.welcomePlanner(id, "Avery").Send != nil {
		t.Fatal("used a disabled manager")
	}
}
