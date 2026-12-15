package workspaceapp

import (
	"testing"
)

func TestComponentIsTypedBeforePreviewAndBoundToReview(t *testing.T) {
	h, c := fixture(t)
	guided(t, h, &c, "begin", "Review credit cards monthly", 200)
	guided(t, h, &c, "activate", "", 200)
	guided(t, h, &c, "status", "", 200)
	for _, text := range []string{"Add upcoming payments component and upload it", "Add 91-day upcoming payments", "Create a script component", "Add upcoming payments with automatic transfers"} {
		guided(t, h, &c, "begin", text, 422)
	}
	q := guided(t, h, &c, "begin", "Add a 14-day upcoming payments chart component", 200)
	if q.Review == "" || q.Proposal.Component == nil || *q.Proposal.Component != (Component{"Due date", "remaining", 14, "chart"}) {
		t.Fatal(q)
	}
	for _, unsafe := range []Component{{"Account", "remaining", 14, "chart"}, {"Due date", "pay", 14, "chart"}, {"Due date", "remaining", 0, "chart"}, {"Due date", "remaining", 14, "submit"}} {
		d := *q.Proposal
		d.Component = &unsafe
		if d.validate(nil) == nil {
			t.Fatal(unsafe)
		}
	}
	c.Proposal.Component.Days++
	guided(t, h, &c, "activate", "", 409)
	c.Action = "open"
	if out := call(t, h, c, 200); out.Active.Component != nil || out.Revision != 1 {
		t.Fatal("active design changed")
	}
}

func TestDateComponentNeverAppliesPaymentMathToGenericRecords(t *testing.T) {
	d, err := localDesign("Track projects with due dates", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = localDesign("Add upcoming payments chart", &d); err == nil {
		t.Fatal("invalid metric")
	}
	next, err := localDesign("Add upcoming dates list", &d)
	if err != nil || next.Component.Metric != "count" || next.validate(&d) != nil {
		t.Fatal(next, err)
	}
}
