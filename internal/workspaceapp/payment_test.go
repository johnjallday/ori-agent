package workspaceapp

import (
	"testing"
	"time"
)

func TestPaymentHistoryRequiresBoundOwnerConfirmation(t *testing.T) {
	h, c := fixture(t)
	s := statementState(t)
	if _, err := s.importFile(command{File: fileBill("Pine Green", "2030-05")}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.store(t.Context(), "local", c, &s, false); err != nil {
		t.Fatal(err)
	}
	c.Action = "open"
	out := call(t, h, c, 200)
	c.Scope, c.Revision, c.Parent = out.Scope, out.Revision, out.Records[0].ID
	c.Action, c.Mode = "payment", "payment"
	c.Values = map[string]string{"amount": "20.00", "date": "2030-06-01", "status": "reported", "ref": "pay1"}
	call(t, h, c, 400)
	c.Action = "check-record"
	for _, bad := range []string{"reversed", "posted", ""} {
		c.Values["status"] = bad
		call(t, h, c, 422)
	}
	for i, kind := range []string{"scheduled", "reported"} {
		c.Values["status"] = kind
		c.Action = "check-record"
		c.Review = call(t, h, c, 200).Review
		c.Action = "confirm-record"
		c.Values["amount"] = "30"
		call(t, h, c, 409)
		c.Values["amount"] = "20.00"
		c.Action = "open"
		if len(call(t, h, c, 200).Records[0].Evidence.Reports) != i {
			t.Fatal("check or stale receipt wrote data")
		}
		c.Action = "confirm-record"
		saved := call(t, h, c, 200)
		call(t, h, c, 409)
		r := saved.Records[0]
		if n, _ := r.remaining(); n != 12000 || len(r.Evidence.Reports) != i+1 || len(r.Evidence.Payments) != 0 {
			t.Fatal("owner observation altered debt")
		}
		c.Revision = saved.Revision
	}
	c.Action = "check-record"
	call(t, h, c, 422)
}

func TestAccountRenameCannotJoinAnotherCardsIssuerHistory(t *testing.T) {
	s := statementState(t)
	s.Setup = &setupPlan{Accounts: []account{{"card", "Credit cards", "Pine Green"}}}
	connect(t, &s, 0)
	refresh(t, &s, 0)
	s.Records[0].Evidence.IssuerAccount = "" // pre-reconciliation saved record
	if err := s.configureAccount(command{Selected: "Credit cards", ID: "card", Values: map[string]string{"name": "Pine Blue"}}); err != nil {
		t.Fatal(err)
	}
	connect(t, &s, 1)
	step(t, &s, 1, "replay", "")
	if s.procedure(command{Action: "import", Issuer: issuers[1]}, time.Now()) == nil {
		t.Fatal("same-site nickname switch accepted")
	}
	if n, _ := s.Records[0].remaining(); n != 10000 || len(s.Records[0].Evidence.Payments) != 1 {
		t.Fatal("changed the original payment")
	}
}

func TestIssuerPaymentSequenceRetainsHistoryAndCannotResurrect(t *testing.T) {
	s := statementState(t)
	connect(t, &s, 0)
	refresh(t, &s, 0)
	id := s.Records[0].ID
	if err := s.reportPayment(command{Parent: id, Values: map[string]string{"amount": "20", "date": "2030-05-18", "status": "reported", "ref": "pay1"}}); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		mode   string
		want   int64
		events int
	}{{"current", 10000, 1}, {"multiple", 8500, 2}, {"reversal", 10500, 3}, {"reversal", 10500, 3}, {"current", 10500, 3}} {
		step(t, &s, 0, "portal", tc.mode)
		refresh(t, &s, 0)
		r := s.Records[0]
		if n, _ := r.remaining(); n != tc.want || len(r.Evidence.Payments) != tc.events || len(r.Evidence.Reports) != 1 {
			t.Fatal(tc.mode, n, r.Evidence)
		}
	}
	r := s.Records[0]
	for _, p := range []Payment{{Period: "2030-05", Ref: "unknown", Status: "reversed", Cents: 2000}, {Period: "2030-05", Ref: "pay4", Status: "reversed", Cents: 1}, {Period: "2030-06", Ref: "pay4", Status: "posted", Cents: 1500}} {
		if r.observePayment(p) == nil {
			t.Fatal("accepted mismatched payment")
		}
	}
}
