package workspaceapp

import "testing"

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
