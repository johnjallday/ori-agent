package workspaceapp

import (
	"slices"
	"testing"
)

func TestOnlySupportedSectionsCanBeRearranged(t *testing.T) {
	h, c := fixture(t)
	guided(t, h, &c, "begin", "Review credit cards monthly", 200)
	for _, e := range []layoutEdit{{"entry", "before", "access"}, {"list", "hide", ""}, {"summary", "compact", ""}, {"dashboard", "before", "list"}, {"entry", "show", ""}, {"summary", "after", "summary"}} {
		c.Edit = &e
		guided(t, h, &c, "edit", "", 422)
	}
	for _, e := range []layoutEdit{{"entry", "after", "list"}, {"summary", "hide", ""}, {"dashboard", "show", ""}, {"summary", "show", ""}, {"list", "compact", ""}, {"list", "pending", ""}} {
		c.Edit = &e
		guided(t, h, &c, "edit", "", 200)
	}
	c.Edit = nil
	d := guided(t, h, &c, "resume", "", 200).Proposal
	if !slices.Equal(d.Order, []string{"summary", "dashboard", "list", "entry"}) || d.HideSummary || !d.Dashboard || !d.PendingFirst || !d.Compact {
		t.Fatal(d)
	}
	guided(t, h, &c, "activate", "", 200)
	guided(t, h, &c, "status", "", 200)
	if v := guided(t, h, &c, "customize", "", 200); v.Review != "" || !v.Proposal.Compact {
		t.Fatal(v)
	}
	c.Edit = &layoutEdit{"summary", "hide", ""}
	if v := guided(t, h, &c, "edit", "", 200); v.Review == "" || !v.Proposal.HideSummary {
		t.Fatal(v)
	}
	for _, bad := range [][]string{{"entry"}, {"entry", "list", "list", "summary"}, {"entry", "access", "summary", "list"}} {
		d.Order = bad
		if d.validate(nil) == nil {
			t.Fatal(bad)
		}
	}
}
