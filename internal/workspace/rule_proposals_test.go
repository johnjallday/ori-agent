package workspace

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
)

func TestRuleDraftsStayPrivateUntilTheirOwnOfferIsAccepted(t *testing.T) {
	s, _, _ := newRuleTestStore(t)
	drafts := []RuleDraft{{Text: "", Reason: "invalid"}}
	for i := range 8 {
		drafts = append(drafts, RuleDraft{Text: fmt.Sprintf("Sort by year %d", i), Reason: "The folder has year names"})
	}
	p, err := s.QueueRuleDrafts("ws1", ProposalFromRun, "run-a", drafts)
	if err != nil || len(p) != 5 {
		t.Fatalf("queue: %v %v", p, err)
	}
	raw, err := s.ReadRaw("ws1")
	if err != nil || raw != "" {
		t.Fatalf("memory: %q %v", raw, err)
	}
	rev := ruleRevision(t, s)
	ids := []string{p[2].ID, p[0].ID}
	if err := s.AcceptRuleProposals("ws1", rev, ProposalFromRun, "run-b", ids, nil); !errors.Is(err, ErrProposalGone) {
		t.Fatal(err)
	}
	if err := s.AcceptRuleProposals("ws1", rev, ProposalFromRun, "run-a", ids, nil); err != nil {
		t.Fatal(err)
	}
	rules, err := s.ApprovedRules("ws1")
	if err != nil || !slices.Equal(rules, []string{p[2].Text, p[0].Text}) {
		t.Fatal(rules, err)
	}
	pending, _ := s.RuleProposals("ws1")
	if len(pending) != 3 {
		t.Fatal(pending)
	}
}
func TestBaselineAloneRequestsRuleDrafts(t *testing.T) {
	for _, goal := range []string{"tidy", "## Outcome\nTidy"} {
		for _, cycle := range []int{1, 2} {
			prompt := BuildMissionSystemPrompt(MissionPromptInputs{Mission: goal, CycleOrdinal: cycle})
			if strings.Contains(prompt, "proposed_rules") != (cycle == 1) {
				t.Fatal(cycle, goal)
			}
		}
	}
	out, err := ParseMissionRunOutput("ws1", "run", `{"items":[],"suggested_charter":"## Outcome\nKeep reports tidy.\n## Boundaries\nRetain all files.","proposed_rules":[{"text":"Never delete files; archive instead.","reason":"owner brief"},{"text":"Retain all files.","reason":"owner brief"},{"text":"how","reason":"why"},7]}`)
	if err != nil || len(out.ProposedRules) != 1 || out.ProposedRules[0].Text != "how" {
		t.Fatal(out, err)
	}
}
