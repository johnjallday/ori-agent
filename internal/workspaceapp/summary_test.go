package workspaceapp

import (
	"strings"
	"testing"
)

func (s State) insights(r Record) []string {
	lines, _ := s.statementInsights(r)
	return lines
}

func TestExcludedPostingCannotSupportSubscriptionComparison(t *testing.T) {
	s := statementState(t)
	s.Active.Transactions = true
	connect(t, &s, 0)
	refresh(t, &s, 0)
	step(t, &s, 0, "portal", "prior")
	refresh(t, &s, 0)
	for _, r := range s.Records {
		if err := s.correct(command{Action: "reviewed", ID: r.ID}); err != nil {
			t.Fatal(err)
		}
	}
	increase := func() bool { return strings.Contains(strings.Join(s.insights(s.Records[0]), " "), "Price increase") }
	if !increase() {
		t.Fatal("missing comparison")
	}
	_, pairs := s.statementInsights(s.Records[0])
	if len(pairs) != 1 || pairs[0].PriorID != s.Records[1].ID || pairs[0].Merchant != "CloudMusic" || pairs[0].Before.Cents != 900 || pairs[0].After.Cents != 1200 {
		t.Fatal("missing comparable sources", pairs)
	}
	if err := s.linkCharge(command{ID: s.Records[1].ID, Mode: "exclude", Values: map[string]string{"ref": "b1"}}); err != nil {
		t.Fatal(err)
	}
	if _, pairs := s.statementInsights(s.Records[0]); increase() || len(pairs) != 0 {
		t.Fatal("excluded evidence in comparison")
	}
}

func TestStatementFactsNeverSubstituteBalanceOrPendingForSpending(t *testing.T) {
	s := statementState(t)
	for i := range issuers {
		connect(t, &s, i)
		refresh(t, &s, i)
	}
	var total int64
	var known int
	for _, r := range s.Records {
		f := s.facts(r)
		if f.Remaining != nil {
			total += *f.Remaining
			known++
		}
		if len(f.Postings) != 0 {
			t.Fatal("unreviewed projection")
		}
	}
	if total != 22000 || known != 3 {
		t.Fatal(total, known)
	}
	s.Active.Transactions = true
	r := s.Records[0]
	f := s.facts(r)
	if len(f.Postings) != 3 || f.Postings[1].Status != "Possible duplicate" || f.Postings[2].Status != "Possible duplicate" {
		t.Fatal(f)
	}
	if err := s.linkCharge(command{ID: r.ID, Mode: "include", Values: map[string]string{"ref": "a1", "category": "Music"}}); err != nil {
		t.Fatal(err)
	}
	if p := s.facts(r).Postings[0]; p.Status != "Linked" || p.Cents != 1200 || p.Category != "Music" {
		t.Fatal(p)
	}
	r.Evidence.Charges[0].Cents++
	if s.facts(r).Postings[0].Status != "Changed posting" {
		t.Fatal("retargeted link")
	}
	r.Evidence.Charges[0].Pending = true
	if s.facts(r).Postings[0].Status != "Pending" {
		t.Fatal("counted pending")
	}
	r.Evidence.Charges = nil
	if s.facts(r).Postings[0].Status != "Missing posting" {
		t.Fatal("silently lost link")
	}
}
