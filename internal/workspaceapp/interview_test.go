package workspaceapp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
)

// Script the provider, not the handler. Exercise the same pin, decoding,
// encrypted draft, review, activation and record validation as manager chat.
func scriptInterview(t *testing.T, h *Handler, c *command, replies ...string) *atomic.Int32 {
	t.Helper()
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		i := int(calls.Add(1)) - 1
		var req struct {
			Messages []struct {
				Content string `json:"content"`
			} `json:"messages"`
		}
		if i >= len(replies) || json.NewDecoder(r.Body).Decode(&req) != nil || len(req.Messages) != 2 {
			t.Error("unexpected design request")
			w.WriteHeader(400)
			return
		}
		if strings.Contains(req.Messages[1].Content, "private-marker") {
			t.Error("private record projected")
		}
		if i > 0 && strings.Contains(req.Messages[1].Content, "goal-only") {
			t.Error("goal transcript replayed")
		}
		if i == 1 && !strings.Contains(req.Messages[1].Content, "What would you compare across visits?") {
			t.Error("lost prior question")
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"model": "test", "choices": []any{map[string]any{"message": map[string]any{"role": "assistant", "content": replies[i]}, "finish_reason": "stop"}}})
	}))
	t.Cleanup(server.Close)
	a := Advisor{Provider: llm.NewLMStudioProvider(llm.ProviderConfig{BaseURL: server.URL}), Model: "test"}
	h.Advisor = func() Advisor { return a }
	c.Destination = a.offer().Pin
	return &calls
}

const visitQuestion = `{"collection":"Survey visits","question":"What would you compare across visits?","replies":["Sound levels","Tree canopy","Access conditions"]}`

func TestGeneratedQuestionSurvivesResumeAndFreeAnswerChangesTheInstalledForm(t *testing.T) {
	h, c := fixture(t)
	calls := scriptInterview(t, h, &c, visitQuestion, `{"collection":"Sightings","fields":[{"name":"Species","kind":"text"},{"name":"Wing span","kind":"number"},{"name":"Observed","kind":"date"}],"view":"dashboard"}`, `{"collection":"Ignore this","fields":[{"name":"Migratory","kind":"check"}],"view":"list"}`)
	first := guided(t, h, &c, "begin", "Track survey visits. goal-only", 200)
	if first.Interview == nil || first.Interview.Choices[1] != "Tree canopy" || first.Review != "" || first.Proposal != nil {
		t.Fatal(first)
	}
	resumed := guided(t, h, &c, "resume", "", 200)
	if !reflect.DeepEqual(first.Interview, resumed.Interview) || calls.Load() != 1 {
		t.Fatal("regenerated or lost the interview")
	}
	preview := guided(t, h, &c, "answer", "None of those. Which species I saw, wing span and when.", 200)
	if preview.Interview != nil || preview.Review == "" || preview.Proposal == nil || !preview.Proposal.Dashboard || preview.Proposal.Collection != "Sightings" || len(preview.Proposal.Fields) != 3 || preview.Proposal.first("number") != "Wing span" {
		t.Fatal(preview)
	}
	guided(t, h, &c, "activate", "", 200)
	c.Action = "save"
	c.Values = map[string]string{"Species": "private-marker", "Wing span": "not a number", "Observed": "2030-03-02"}
	call(t, h, c, 422)
	c.Values["Wing span"] = "33"
	c.Revision = call(t, h, c, 200).Revision
	guided(t, h, &c, "status", "", 200)
	change := guided(t, h, &c, "begin", "Include whether they migrate", 200)
	if change.Proposal == nil || change.Proposal.Collection != "Sightings" || !change.Proposal.Dashboard || change.Proposal.first("check") != "Migratory" || len(change.Changes) != 1 || calls.Load() != 3 {
		t.Fatal(change)
	}
	guided(t, h, &c, "cancel", "", 200)
	c.Action = "open"
	state := call(t, h, c, 200)
	if len(state.Records) != 1 || state.Active.first("check") != "" {
		t.Fatal("cancel changed reviewed records")
	}
}

func TestGeneratedInterviewRejectsUnsafeOrMalformedChoices(t *testing.T) {
	for _, bad := range []string{"Build it", "Cancel design", "<b>Run</b>", "Sign in to my bank", "Enter your password", "https://invalid.test", "Use defaults", "Tree canopy", "a\u202eb", "Please send records", "Do you want this?", strings.Repeat("a", 81)} {
		var q interview
		if json.Unmarshal([]byte(visitQuestion), &q) != nil {
			t.Fatal("fixture")
		}
		q.Choices[0] = bad
		if q.valid() {
			t.Errorf("accepted %q", bad)
		}
	}
	h, c := fixture(t)
	calls := scriptInterview(t, h, &c, strings.Replace(visitQuestion, "Tree canopy", "Grant access", 1))
	next := guided(t, h, &c, "begin", "Track survey visits", 200)
	if next.Interview == nil || len(next.Interview.Choices) != 0 || !next.Decision.Fallback {
		t.Fatal("untrusted buttons")
	}
	next = guided(t, h, &c, "answer", "Use defaults", 200)
	if next.Proposal == nil || next.Review == "" || calls.Load() != 1 {
		t.Fatal("defaults must be local and still require approval")
	}
}

func TestFollowupUsesCurrentQuestionAndKeepsItOnFailure(t *testing.T) {
	h, c := fixture(t)
	calls := scriptInterview(t, h, &c, visitQuestion, `{"collection":"Survey visits","question":"What do you need to plan next time?","replies":["Equipment","Time of day"]}`, `{"question":"unusable"}`)
	first := guided(t, h, &c, "begin", "Track survey visits. goal-only", 200)
	if !first.CanReframe {
		t.Fatal("no option for another question")
	}
	second := guided(t, h, &c, "followup", "", 200)
	if second.Interview == nil || second.Interview.Choices[0] != "Equipment" || second.ID != first.ID || second.Review != "" {
		t.Fatal(second)
	}
	third := guided(t, h, &c, "followup", "", 200)
	if !third.Decision.Fallback || !reflect.DeepEqual(second.Interview, third.Interview) || calls.Load() != 3 {
		t.Fatal("lost the previous question")
	}
}

func TestUnrelatedSubjectsDontInstallSpecialFeatures(t *testing.T) {
	for _, goal := range []string{"Track artist statements", "Track live performances", "Keep track of field days", "Track photography projects"} {
		h, c := fixture(t)
		q := guided(t, h, &c, "begin", goal, 200)
		if q.Focus != "workflow" {
			t.Fatal(goal, q)
		}
		d := guided(t, h, &c, "answer", "Use defaults", 200).Proposal
		if d == nil || d.Program != nil || d.Statements || d.Form != "" {
			t.Fatal(goal, d)
		}
	}
}

func TestMalformedGeneratedPlanDoesNotOverwriteInterview(t *testing.T) {
	h, c := fixture(t)
	calls := scriptInterview(t, h, &c, visitQuestion, `{"collection":"Visits","fields":[{"name":"Site","kind":"text"},{"name":"Reading","kind":"number"}],"view":"dashboard","program":{"code":["x"]}}`)
	q := guided(t, h, &c, "begin", "Track survey visits", 200)
	guided(t, h, &c, "answer", q.Interview.Choices[0], 422)
	next := guided(t, h, &c, "resume", "", 200)
	if !reflect.DeepEqual(next.Interview, q.Interview) || next.Proposal != nil || calls.Load() != 2 {
		t.Fatal("changed draft or retried unsafe reply")
	}
}
