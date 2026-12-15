package workspaceapp

import (
	"reflect"
	"testing"
)

func TestDepositSetupDoesNotCreateCardDebt(t *testing.T) {
	h, c := fixture(t)
	preview := guided(t, h, &c, "begin", "Review checking and savings accounts monthly", 200)
	if !preview.Proposal.DepositsOnly || !preview.Proposal.ManualOnly || !reflect.DeepEqual(preview.Proposal.Fields, depositFields) {
		t.Fatal(preview)
	}
	guided(t, h, &c, "activate", "", 200)
	c.Action, c.Mode, c.Selected = "setup", "account", "Checking accounts"
	c.Values = map[string]string{"name": "private-marker"}
	out := call(t, h, c, 200)
	c.Revision = out.Revision
	c.Mode, c.Answers = "plan", []selection{{"Credit cards", 1}}
	call(t, h, c, 422)
	c.Action, c.Parent = "save", "unknown"
	c.Values = map[string]string{"Period": "2030-05", "Balance": "300"}
	call(t, h, c, 422)
	c.Parent = out.Setup.Accounts[0].ID
	out = call(t, h, c, 200)
	r := out.Records[0]
	if !r.Deposit || r.Parent != c.Parent || r.Values["Account"] != "private-marker" || out.Facts[r.ID].Remaining != nil {
		t.Fatal(r)
	}
	c.Revision, c.ID, c.Action = out.Revision, r.ID, "reviewed"
	out = call(t, h, c, 200)
	if out.Records[0].outstanding() {
		t.Fatal("treated a deposit as debt")
	}
	c.Revision, c.Action, c.Mode, c.ID = out.Revision, "setup", "account", c.Parent
	c.Values = map[string]string{"name": "Renamed"}
	changed := call(t, h, c, 200).Records[0]
	if changed.ID != r.ID || changed.Values["Account"] != "Renamed" || changed.Values["Balance"] != "300.00" {
		t.Fatal(changed)
	}
}

func TestManualExpenseIsNotIssuerEvidenceAndSurvivesRefresh(t *testing.T) {
	s := statementState(t)
	connect(t, &s, 0)
	refresh(t, &s, 0)
	before := s.Records[0]
	c := command{Parent: before.ID, Values: map[string]string{"merchant": "Shop", "date": "2030-05-01", "amount": "32", "category": ""}}
	if s.expense(c) == nil {
		t.Fatal("missing reviewed capability")
	}
	s.Active.Transactions = true
	if err := s.expense(c); err != nil {
		t.Fatal(err)
	}
	c.ID = s.Records[0].Manual[0].ID
	for _, v := range []string{"", "0", "2.123", "-1", "NaN"} {
		c.Values["amount"] = v
		if s.expense(c) == nil {
			t.Fatal(v)
		}
	}
	c.Values["amount"], c.Values["category"] = "19.25", "Food"
	if err := s.expense(c); err != nil {
		t.Fatal(err)
	}
	refresh(t, &s, 0)
	after := s.Records[0]
	if len(after.Manual) != 1 || after.Manual[0].ID != c.ID || after.Manual[0].Cents != 1925 || !after.Manual[0].Corrected || !reflect.DeepEqual(before.Evidence, after.Evidence) {
		t.Fatal(after)
	}
	step(t, &s, 0, "portal", "prior")
	refresh(t, &s, 0)
	c.Parent = s.Records[1].ID
	if s.expense(c) == nil || len(s.Records[1].Manual) > 0 {
		t.Fatal("transaction crossed statement boundaries")
	}
}
