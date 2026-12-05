package workspace

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestSentencesTheOwnerSavesBecomeRulesThroughTheQueueAndNoneIsLeftWaiting(t *testing.T) {
	s, _, _ := newRuleTestStore(t)
	sentences := []string{"Each folder in Clients holds one client's work.", "  Loose ones are grouped by year.  ",
		"Each folder in Clients holds one client's work."}
	out, err := s.AcceptRuleSentences("ws1", ruleRevision(t, s), ProposalFromReading, "confirm-1", sentences)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(out.Saved, []string{"Each folder in Clients holds one client's work.", "Loose ones are grouped by year."}) ||
		out.Approved != 2 || len(out.Refused) != 0 {
		t.Fatalf("out = %+v", out)
	}
	rules, _ := s.ApprovedRules("ws1")
	if !slices.Equal(rules, out.Saved) {
		t.Fatalf("rules = %q", rules)
	}
	if pending, _ := s.RuleProposals("ws1"); len(pending) != 0 {
		t.Fatalf("left waiting in Memory: %+v", pending)
	}
	// A sentence already a rule is not added twice.
	again, err := s.AcceptRuleSentences("ws1", ruleRevision(t, s), ProposalFromReading, "confirm-2",
		[]string{"each folder in clients holds one client's work."})
	if err != nil || len(again.Saved) != 0 || len(again.Already) != 1 || again.Approved != 2 {
		t.Fatalf("again = %+v %v", again, err)
	}
}

func TestAFullHomeOrAMovedMemorySavesNoSentenceAndLeavesTheQueueAsItWas(t *testing.T) {
	s, _, _ := newRuleTestStore(t)
	waiting, err := s.ProposeRule("ws1", ProposalFromAgent, "chat", RuleDraft{Text: "Name stems by date.", Reason: "chat"})
	if err != nil {
		t.Fatal(err)
	}
	for i := range MaxWorkspaceRules - 1 {
		if err := s.AddRule("ws1", ruleRevision(t, s), fmt.Sprintf("Rule %d", i)); err != nil {
			t.Fatal(err)
		}
	}
	out, err := s.AcceptRuleSentences("ws1", ruleRevision(t, s), ProposalFromReading, "confirm",
		[]string{"One more.", "And another."})
	if !errors.Is(err, ErrRulesFull) || len(out.Saved) != 0 || out.Approved != MaxWorkspaceRules-1 {
		t.Fatalf("full = %+v %v", out, err)
	}
	pending, _ := s.RuleProposals("ws1")
	if len(pending) != 1 || pending[0].ID != waiting.ID {
		t.Fatalf("queue after a refused save = %+v", pending)
	}
	if _, err := s.AcceptRuleSentences("ws1", "stale", ProposalFromReading, "confirm", []string{"One more."}); !errors.Is(err, ErrMemoryConflict) {
		t.Fatalf("stale revision: %v", err)
	}
	// One fits: saved, and the suggestion of the same words waiting from chat
	// is the one accepted.
	out, err = s.AcceptRuleSentences("ws1", ruleRevision(t, s), ProposalFromReading, "confirm", []string{"Name stems by date."})
	if err != nil || len(out.Saved) != 1 || out.Approved != MaxWorkspaceRules {
		t.Fatalf("last = %+v %v", out, err)
	}
	if pending, _ := s.RuleProposals("ws1"); len(pending) != 0 {
		t.Fatalf("queue = %+v", pending)
	}
}

func TestASentenceThatFailsARuleCheckIsRefusedAndTheOthersAreSaved(t *testing.T) {
	s, _, _ := newRuleTestStore(t)
	long := strings.Repeat("x", RuleMaxChars+1)
	out, err := s.AcceptRuleSentences("ws1", ruleRevision(t, s), ProposalFromReading, "confirm",
		[]string{long, "Keep stems loose.", ""})
	if err != nil || len(out.Saved) != 1 || len(out.Refused) != 2 {
		t.Fatalf("out = %+v %v", out, err)
	}
	if !strings.Contains(out.Refused[0].Reason, "300") || out.Refused[1].Reason != "A rule must not be empty." {
		t.Fatalf("refused = %+v", out.Refused)
	}
	if _, err := s.AcceptRuleSentences("ws1", ruleRevision(t, s), ProposalFromReading, "confirm",
		make([]string, MaxPendingRules+1)); !errors.Is(err, ErrTooManySentences) {
		t.Fatalf("too many: %v", err)
	}
}

func TestAnEarlierDismissalDoesNotOutweighTheOwnersPressAndAWaitingRuleIsNotCopied(t *testing.T) {
	s, _, dir := newRuleTestStore(t)
	p, err := s.ProposeRule("ws1", ProposalFromAgent, "chat", RuleDraft{Text: "Group loose ones by year.", Reason: "chat"})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.DismissRuleProposal("ws1", p.ID); err != nil {
		t.Fatal(err)
	}
	// A rule approved on another computer: in the file, waiting here.
	path := filepath.Join(dir, MemoryFileName)
	if err := os.WriteFile(path, []byte("- [rule, 2026-12-01, owner:0123456789ab] Albums hold their songs.\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	out, err := s.AcceptRuleSentences("ws1", ruleRevision(t, s), ProposalFromReading, "confirm",
		[]string{"Group loose ones by year.", "Albums hold their songs."})
	if err != nil || !slices.Equal(out.Saved, []string{"Group loose ones by year."}) ||
		!slices.Equal(out.Already, []string{"Albums hold their songs."}) || out.Approved != 1 {
		t.Fatalf("out = %+v %v", out, err)
	}
}
