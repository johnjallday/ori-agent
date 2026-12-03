package workspace

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestUseRuleOfferChecksGoalAndCapacityBeforeKeepingAnything(t *testing.T) {
	memory, a, _ := newRuleTestStore(t)
	SetRuleApprovals(a)
	t.Cleanup(func() { SetRuleApprovals(nil) })
	store := NewInMemoryStore()
	ws := NewWorkspace(CreateWorkspaceParams{Name: "Archive"})
	ws.ID = "ws1"
	ws.Mission = "Original"
	run := MissionRunRecord{RunID: "first", Succeeded: true, HasRuleOffer: true, SuggestedCharter: "## Outcome\nArchive", GoalDigest: GoalDigest(ws.Mission)}
	ws.MissionRuns = []MissionRunRecord{run}
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	h := NewHTTPHandler(store, nil, nil)
	h.folderResolver = memory.resolver
	drafts, err := memory.QueueRuleDrafts(ws.ID, ProposalFromRun, run.RunID, []RuleDraft{{Text: "Index volumes", Reason: "Yearly volumes"}, {Text: "Date reports", Reason: "Monthly reports"}})
	if err != nil || len(drafts) != 2 {
		t.Fatal(drafts, err)
	}
	revision := func() string {
		v, err := memory.RuleView(ws.ID)
		if err != nil {
			t.Fatal(err)
		}
		return v.Revision
	}
	use := func() *httptest.ResponseRecorder {
		out := httptest.NewRecorder()
		h.useMissionOffer(out, ws.ID, missionOfferSelection{RunID: run.RunID, Selected: []string{drafts[0].ID, drafts[1].ID}, Revision: revision()})
		return out
	}
	ws.Mission = "Replacement"
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	if out := use(); out.Code != http.StatusConflict {
		t.Fatal(out)
	}
	if rules, _ := memory.ApprovedRules(ws.ID); len(rules) != 0 {
		t.Fatal(rules)
	}
	ws.Mission = "Original"
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	for i := range MaxWorkspaceRules - 1 {
		if err := memory.AddRule(ws.ID, revision(), fmt.Sprintf("Existing %d", i)); err != nil {
			t.Fatal(err)
		}
	}
	out := use()
	if out.Code != http.StatusConflict || !strings.Contains(out.Body.String(), RulesFullSentence) {
		t.Fatal(out)
	}
	got, _ := store.Get(ws.ID)
	pending, _ := memory.RuleProposals(ws.ID)
	rules, _ := memory.ApprovedRules(ws.ID)
	if got.Mission != ws.Mission || len(pending) != 2 || len(rules) != MaxWorkspaceRules-1 {
		t.Fatal(got.Mission, pending, rules)
	}
}
