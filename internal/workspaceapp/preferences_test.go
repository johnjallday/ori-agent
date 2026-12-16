package workspaceapp

import (
	"context"
	"testing"
	"time"
)

func sampleBill(account, month string, charges ...Charge) Record {
	r := newStatement(map[string]string{"Account": account, "Period": month, "Balance": "50.00", "Minimum": "1.00", "Due date": month + "-28", "Reviewed": "true"}, "CSV", account, false)
	r.Evidence.Charges = charges
	now := time.Now()
	r.Evidence.ConfirmedAt = &now
	return r
}

func teachRule(t *testing.T, s *State, r Record, ref, field, value, scope, effect string) {
	t.Helper()
	if err := s.preference(command{ID: r.ID, Values: map[string]string{"operation": "remember", "scope": scope, "ref": ref, "field": field, "value": value, "effect": effect}}); err != nil {
		t.Fatal(err)
	}
}

func TestPreferenceScopeAndReversibility(t *testing.T) {
	s := statementState(t)
	s.Active.Transactions = true
	c := Charge{Ref: "a", Merchant: "Amazon", Date: "2030-01-02", Cents: 123}
	r := sampleBill("Red", "2030-01", c)
	other := sampleBill("Blue", "2030-01", c)
	s.Records = []Record{r, other}
	s.Preferences = map[string]string{"Amazon": "Existing"}
	r.Evidence.Corrections = map[string]string{"a": "Mine"}
	teachRule(t, &s, r, "a", "merchant", "Shop", "account", "apply")
	if s.merchant(r, c) != "Mine" || s.merchant(other, c) != "Existing" || other.Values["Reviewed"] != "true" {
		t.Fatal("alias displaced correction or affected another account")
	}
	teachRule(t, &s, r, "a", "category", "Default", "workspace", "apply")
	teachRule(t, &s, r, "a", "category", "Shopping", "account", "suggest")
	if s.facts(r).Postings[0].Status != "Not linked" || r.Evidence.Links != nil || r.Evidence.ConfirmedAt == nil || len(r.Evidence.Payments) != 0 {
		t.Fatal("changed evidence")
	}
	later := sampleBill("Red", "2030-02", c)
	s.Records = append(s.Records, later)
	for _, bill := range s.Records {
		if err := s.linkCharge(command{ID: bill.ID, Mode: "include", Values: map[string]string{"ref": "a"}}); err != nil {
			t.Fatal(err)
		}
	}
	category := func(r Record) string { return s.facts(r).Postings[0].Category }
	if category(later) != "" || category(other) != "Default" || s.merchant(later, c) != "Shop" {
		t.Fatal("suggestion applied or match escaped")
	}
	p := s.Rules[len(s.Rules)-1]
	change := func(op string) {
		t.Helper()
		if err := s.preference(command{ID: p.ID, Values: map[string]string{"operation": op, "value": "Shopping", "effect": "apply"}}); err != nil {
			t.Fatal(err)
		}
	}
	change("edit")
	teachRule(t, &s, r, "a", "category", "One-off", "once", "apply")
	if category(r) != "One-off" || category(later) != "Shopping" {
		t.Fatal("lost override")
	}
	change("pause")
	if category(later) != "Default" {
		t.Fatal("paused rule won")
	}
	change("resume")
	change("forget")
	if category(later) != "Default" || category(r) != "One-off" || r.Evidence.Charges[0] != c {
		t.Fatal("forget changed original or override")
	}
}

func TestPrivatePreferenceReceipt(t *testing.T) {
	h, c := fixture(t)
	s := statementState(t)
	r := sampleBill("Green", "2030-01", Charge{Ref: "1", Merchant: "PRIVATE"})
	s.Records = []Record{r}
	n, err := h.store(context.Background(), "local", c, &s, false)
	if err != nil {
		t.Fatal(err)
	}
	c.Action, c.Revision = "open", n
	c.Scope = call(t, h, c, 200).Scope
	c.Action, c.Mode, c.ID = "check-record", "preference", r.ID
	c.Values = map[string]string{"operation": "remember", "field": "category", "value": "Books", "ref": "1", "effect": "apply"}
	call(t, h, c, 422)
	c.Values["scope"] = "account"
	c.Review = call(t, h, c, 200).Review
	c.Action = "confirm-record"
	c.Values["scope"] = "workspace"
	call(t, h, c, 409)
	c.Values["scope"] = "account"
	if len(call(t, h, c, 200).Rules) != 1 {
		t.Fatal("rule not saved")
	}
	call(t, h, c, 409)
	c = command{Action: "open", Workspace: "two", Vault: c.Vault}
	if len(call(t, h, c, 200).Rules) != 0 {
		t.Fatal("cross-workspace disclosure")
	}
	if err := h.Vault.Lock(context.Background(), c.Vault); err != nil {
		t.Fatal(err)
	}
	c.Workspace = "one"
	call(t, h, c, 423)
}
