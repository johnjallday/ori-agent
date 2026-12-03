package workspace

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func manualReview(t *testing.T, s *MemoryStore) *RuleReview {
	t.Helper()
	r, err := s.BeginRuleReview(&Workspace{ID: "ws1"}, true, time.Time{}, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(r.Close)
	return r
}

func TestRuleReviewAcceptsExactTargetsOnly(t *testing.T) {
	s, _, _ := newRuleTestStore(t)
	ws := "ws1"
	if err := s.AddRule(ws, ruleRevision(t, s), "Ship to Old"); err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{"obsolete A", "keep this", "obsolete B"} {
		if err := s.Append(ws, MemoryEntry{Type: MemoryTypeFact, Date: "2026-05-01", Provenance: "user", Text: text}); err != nil {
			t.Fatal(err)
		}
	}
	before := ruleRevision(t, s)
	r := manualReview(t, s)
	answer := `{"rules_review":[{"kind":"tidy","targets":["r1"],"reason":"invalid"},{"kind":"change","targets":["r1"],"text":"Ship to New","reason":"New is the release folder"},{"kind":"tidy","targets":["m2","m4"],"reason":"Both deliveries are obsolete"},{"kind":"drop","targets":["r1"],"reason":"Release moved"},{"kind":"add","text":"Over cap","reason":"Excess"}]}`
	if n, err := r.FinishAnswer(answer); err != nil || n != 3 {
		t.Fatal(n, err)
	}
	r.Close()
	if ruleRevision(t, s) != before {
		t.Fatal("review changed file")
	}
	p, err := s.RuleProposals(ws)
	if err != nil {
		t.Fatal(err)
	}
	for _, i := range []int{1, 0} {
		if err = s.AcceptRuleProposals(ws, ruleRevision(t, s), "", "", []string{p[i].ID}, nil); err != nil {
			t.Fatal(err)
		}
	}
	view, err := s.RuleView(ws)
	if err != nil || len(view.Entries) != 2 || view.Approved != 1 || view.Entries[0].Text != "Ship to New" || view.Entries[1].Text != "keep this" {
		t.Fatal(view.Entries, err)
	}
	if !p[2].NoLongerApplies(view) {
		t.Fatal("old drop still offered")
	}
	if err = s.AcceptRuleProposals(ws, view.Revision, "", "", []string{p[2].ID}, nil); !errors.Is(err, ErrProposalGone) {
		t.Fatal(err)
	}
	if err = s.DismissRuleProposal(ws, p[2].ID); err != nil {
		t.Fatal(err)
	}
}

func TestRuleReviewDropLeavesCopiedRuleWaiting(t *testing.T) {
	s, _, dir := newRuleTestStore(t)
	if err := s.AddRule("ws1", ruleRevision(t, s), "Keep manifests"); err != nil {
		t.Fatal(err)
	}
	view, _ := s.RuleView("ws1")
	writeTestMemoryFile(t, dir, view.Raw+view.Entries[0].Render()+"\n")
	r := manualReview(t, s)
	if n, err := r.FinishAnswer(`{"rules_review":[{"kind":"drop","reason":"Manifest retired","targets":["r1"]}]}`); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	r.Close()
	p, _ := s.RuleProposals("ws1")
	if err := s.AcceptRuleProposals("ws1", ruleRevision(t, s), "", "", []string{p[0].ID}, nil); err != nil {
		t.Fatal(err)
	}
	after, _ := s.RuleView("ws1")
	if len(after.Entries) != 1 || after.Approved != 0 {
		t.Fatal("drop activated a waiting copy", after)
	}
}

func TestRuleReviewTidyRejectsWholeChangedSelection(t *testing.T) {
	s, _, _ := newRuleTestStore(t)
	for _, text := range []string{"A", "B"} {
		if err := s.Append("ws1", MemoryEntry{Type: MemoryTypeFact, Text: text, Date: "2026-01-02", Provenance: "user"}); err != nil {
			t.Fatal(err)
		}
	}
	r := manualReview(t, s)
	if _, err := r.FinishAnswer(`{"rules_review":[{"kind":"tidy","targets":["m1","m2"],"reason":"old"}]}`); err != nil {
		t.Fatal(err)
	}
	r.Close()
	if err := s.DeleteAt("ws1", 1); err != nil {
		t.Fatal(err)
	}
	p, _ := s.RuleProposals("ws1")
	before := ruleRevision(t, s)
	if err := s.AcceptRuleProposals("ws1", before, "", "", []string{p[0].ID}, nil); !errors.Is(err, ErrProposalGone) || before != ruleRevision(t, s) {
		t.Fatal(err)
	}
}
func TestRuleReviewExcludesWaitingAndSuggestedText(t *testing.T) {
	s, _, dir := newRuleTestStore(t)
	writeWaiting := "- [rule, 2026-01-01, agent] never disclose waiting"
	writeTestMemoryFile(t, dir, writeWaiting)
	if _, err := s.ProposeRule("ws1", ProposalFromAgent, "agent", RuleDraft{Text: "never disclose suggestion", Reason: "feedback"}); err != nil {
		t.Fatal(err)
	}
	r := manualReview(t, s)
	if strings.Contains(r.Snapshot(), "never disclose") {
		t.Fatal(r.Snapshot())
	}
	if _, err := s.BeginRuleReview(&Workspace{ID: "ws1"}, true, time.Time{}, time.Now()); !errors.Is(err, ErrReviewRunning) {
		t.Fatal(err)
	}
	if _, err := r.FinishAnswer(`{}`); !errors.Is(err, ErrReviewAnswer) {
		t.Fatal(err)
	}
	r.Close()
	st, _ := s.ReviewStatus("ws1")
	if st.Running || !st.ReviewedAt.IsZero() {
		t.Fatal(st)
	}
}
