package workspace

import (
	"strings"
	"testing"
	"time"
)

func TestRuleReviewDueUsesDurableClockAndDistinctEvidence(t *testing.T) {
	s, a, _ := newRuleTestStore(t)
	ws := &Workspace{ID: "ws1"}
	now := time.Now().UTC()
	begin := func(store *MemoryStore, manual bool, look, when time.Time, want bool) *RuleReview {
		t.Helper()
		r, err := store.BeginRuleReview(ws, manual, look, when)
		if err != nil || (r != nil) != want {
			t.Fatalf("manual %v, want %v, got %v, err %v", manual, want, r, err)
		}
		if r != nil {
			t.Cleanup(r.Close)
		}
		return r
	}
	begin(s, false, time.Time{}, now, false)
	ws.RememberDismissedSuggestion("A", "No raw prints", "run", now)
	ws.RememberDismissedSuggestion("B", "Another reason", "run", now)
	begin(s, false, time.Time{}, now, false)
	ws.RememberDismissedSuggestion("C", "no raw prints", "run", now)
	r := begin(s, false, time.Time{}, now, true)
	if !strings.Contains(strings.ToLower(r.Snapshot()), "no raw prints") {
		t.Fatal(r.Snapshot())
	}
	if _, err := r.FinishAnswer(`{"rules_review":[]}`); err != nil {
		t.Fatal(err)
	}
	r.Close()
	// New store, no in-memory lease. Old corrections do not count again.
	fresh := NewMemoryStore(s.resolver).WithRuleApprovals(NewRuleApprovals(a.path))
	future := now.Add(reviewInterval)
	begin(fresh, false, now.Add(time.Hour), now.Add(10*24*time.Hour), false)
	begin(fresh, false, time.Time{}, future, false)
	begin(fresh, false, now.Add(time.Hour), future, true).Close()
	begin(fresh, false, now.Add(2*time.Hour), future.Add(time.Hour), false)
	begin(fresh, true, time.Time{}, future, true).Close()
}

func TestRuleReviewDueOverBudgetAloneExceptHomeProject(t *testing.T) {
	s, _, dir := newRuleTestStore(t)
	line := "- [fact, 2026-01-01, user] " + strings.Repeat("a", 470) + "\n"
	writeTestMemoryFile(t, dir, strings.Repeat(line, 22))
	ws := &Workspace{ID: "ws1"}
	ws.SetAssistantProjectLink(&AssistantProjectLink{StationWorkspaceID: "home"})
	if r, err := s.BeginRuleReview(ws, false, time.Time{}, time.Now()); r != nil || err != nil {
		t.Fatal(r, err)
	}
	manual, err := s.BeginRuleReview(ws, true, time.Time{}, time.Now())
	if err != nil || manual == nil {
		t.Fatal(err)
	}
	manual.Close()
	ws.SetAssistantProjectLink(nil)
	r, err := s.BeginRuleReview(ws, false, time.Time{}, time.Now())
	if err != nil || r == nil {
		t.Fatal(err)
	}
	defer r.Close()
	if r.evidence.Omitted < 1 || len(r.evidence.Rules) != 0 {
		t.Fatal(r.evidence)
	}
}
