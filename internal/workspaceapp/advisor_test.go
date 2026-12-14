package workspaceapp

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
)

func TestTemporarySkillDeadlineAndExhaustedDraftNeverRetry(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		_, _ = io.Copy(io.Discard, r.Body)
		select {
		case <-r.Context().Done():
		case <-time.After(2 * time.Second):
			t.Error("provider request was not cancelled")
		}
	}))
	defer server.Close()
	a := Advisor{Provider: llm.NewLMStudioProvider(llm.ProviderConfig{BaseURL: server.URL}), Model: "test"}
	ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
	defer cancel()
	if choice, stats := a.decide(ctx, "direction", "I have a few loans"); choice != "" || !stats.Fallback || stats.Calls != 1 || ctx.Err() != context.DeadlineExceeded {
		t.Fatal(stats)
	}
	h := &Handler{Advisor: func() Advisor { return a }}
	c := command{Mode: "revise", Goal: "add a form", Destination: a.offer().Pin}
	if _, stats := h.advice(context.Background(), c, nil, &designDraft{Turns: decisionLimit}); !stats.Fallback || stats.Calls != 0 {
		t.Fatal(stats)
	}
	if calls.Load() != 1 {
		t.Fatal("expected one bounded request")
	}
}

func TestTemporarySkillIsBoundedAndNeverLoadsRecordsOrTools(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := calls.Add(1)
		b, _ := io.ReadAll(r.Body)
		var parsed struct {
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
			Max   int   `json:"max_tokens"`
			Tools []any `json:"tools"`
		}
		if json.Unmarshal(b, &parsed) != nil || len(parsed.Messages) != 2 || len(parsed.Tools) != 0 || parsed.Max != decisionOutput || strings.Contains(string(b), "private-marker") || strings.Contains(string(b), "workspace_id") {
			t.Error("unexpected context")
		}
		if n == 2 && strings.Contains(string(b), "Track borrowed books") {
			t.Error("included previous turn")
		}
		w.Header().Set("Content-Type", "application/json")
		content := []string{`{"focus":"direction"}`, `{"focus":"both"}`, `{"focus":"dashboard","access":"network"}`}[n-1]
		_ = json.NewEncoder(w).Encode(map[string]any{"model": "test", "choices": []any{map[string]any{"message": map[string]any{"role": "assistant", "content": content}, "finish_reason": "stop"}}})
	}))
	defer server.Close()
	h, c := fixture(t)
	a := Advisor{Provider: llm.NewLMStudioProvider(llm.ProviderConfig{BaseURL: server.URL}), Model: "test"}
	if a.offer() == nil || !a.offer().Local {
		t.Fatal("missing local choice")
	}
	h.Advisor = func() Advisor { return a }
	c.Destination = a.offer().Pin
	c.Values = map[string]string{"unused": "private-marker"}
	guided(t, h, &c, "begin", "Track borrowed books with due dates", 200)
	preview := guided(t, h, &c, "answer", "My friends take mine home too", 200)
	if preview.Proposal.Collection != "Books" || preview.Decision.Fallback {
		t.Fatal(preview)
	}
	next := guided(t, h, &c, "revise", "Add field author", 200)
	if !next.Decision.Fallback || next.Proposal.Dashboard {
		t.Fatal("accepted malformed reply")
	}
	c.Destination = "changed"
	guided(t, h, &c, "revise", "Add field series", 200)
	guided(t, h, &c, "resume", "", 200)
	guided(t, h, &c, "cancel", "", 200)
	if calls.Load() != 3 {
		t.Fatal(calls.Load())
	}
	_, stats := a.decide(context.Background(), "begin", strings.Repeat("x", 2048))
	if stats.Calls != 0 || !stats.Fallback {
		t.Fatal(stats)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if choice, stats := a.decide(ctx, "begin", "Track items"); choice != "" || !stats.Fallback {
		t.Fatal("ignored cancellation")
	}
	if calls.Load() != 3 {
		t.Fatal("unbounded retry")
	}
}
