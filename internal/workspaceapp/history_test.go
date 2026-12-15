package workspaceapp

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
)

func TestConversationAndLayoutShareHistoryAcrossResume(t *testing.T) {
	h, c := fixture(t)
	guided(t, h, &c, "begin", "Review four credit cards monthly", 200)
	guided(t, h, &c, "revise", "Move this above the card list.", 422)
	c.Selected = "list"
	v := guided(t, h, &c, "revise", "Put the ones I haven't reviewed first.", 200)
	if !v.Proposal.PendingFirst || v.Proposal.Dashboard || !v.CanUndo || v.Affected != "list" {
		t.Fatal(v)
	}
	c.Edit = &layoutEdit{Section: "summary", Op: "after", Target: "list"}
	guided(t, h, &c, "edit", "", 200)
	c.Edit = nil
	c.Selected = "summary"
	v = guided(t, h, &c, "revise", "Move this above the card list.", 200)
	if v.Affected != "summary" || slices.Index(v.Proposal.order(), "summary") > slices.Index(v.Proposal.order(), "list") {
		t.Fatal(v)
	}
	guided(t, h, &c, "undo", "", 200)
	guided(t, h, &c, "undo", "", 200)
	old := c
	guided(t, h, &c, "undo", "", 200)
	guided(t, h, &old, "activate", "", 409)
	v = guided(t, h, &c, "resume", "", 200)
	if v.CanUndo || !v.CanRedo || v.Proposal.PendingFirst || !slices.Equal(defaultOrder, v.Proposal.order()) {
		t.Fatal(v)
	}
	v = guided(t, h, &c, "redo", "", 200)
	if !v.Proposal.PendingFirst || !v.CanRedo || !v.CanUndo {
		t.Fatal(v)
	}
	guided(t, h, &c, "revise", "Hide this", 200)
	guided(t, h, &c, "redo", "", 422)
}

func TestLateAdvisorCannotReplaceVisualEdit(t *testing.T) {
	h, c := fixture(t)
	guided(t, h, &c, "begin", "Track books with a dashboard", 200)
	started, release := make(chan struct{}), make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-release
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"model": "test", "choices": []any{map[string]any{"message": map[string]string{"role": "assistant", "content": `{"collection":"Books","fields":[{"name":"Author","kind":"text"}],"view":"list"}`}, "finish_reason": "stop"}}})
	}))
	defer server.Close()
	a := Advisor{Provider: llm.NewLMStudioProvider(llm.ProviderConfig{BaseURL: server.URL}), Model: "test"}
	h.Advisor = func() Advisor { return a }
	late := c
	late.Mode, late.Goal, late.Destination = "revise", "Include who wrote it", a.offer().Pin
	data, _ := json.Marshal(late)
	r := httptest.NewRequest("POST", "http://localhost:8931/api/workspace-app", bytes.NewReader(data))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Origin", "http://localhost:8931")
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	r.RemoteAddr = "127.0.0.1:3210"
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() { defer close(done); h.ServeHTTP(w, r) }()
	func() {
		defer close(release)
		select {
		case <-started:
		case <-time.After(5 * time.Second):
			t.Fatal("advisor not reached")
		}
		c.Edit = &layoutEdit{Section: "summary", Op: "hide"}
		guided(t, h, &c, "edit", "", 200)
	}()
	<-done
	if w.Code != 409 {
		t.Fatal(w.Code, w.Body.String())
	}
	v := guided(t, h, &c, "resume", "", 200)
	if !v.Proposal.HideSummary || len(v.Proposal.Fields) != 2 {
		t.Fatal(v)
	}
}
