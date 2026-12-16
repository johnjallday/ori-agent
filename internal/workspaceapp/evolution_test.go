package workspaceapp

import (
	"reflect"
	"testing"
)

func TestStillWantedTracksActualCoverageAndRequiresNewReview(t *testing.T) {
	h, c := fixture(t)
	guided(t, h, &c, "begin", "Review credit cards monthly", 200)
	guided(t, h, &c, "activate", "", 200)
	guided(t, h, &c, "status", "", 200)
	gap := guided(t, h, &c, "begin", "Add spending by category and a live bank connection", 200)
	if gap.ID != "" || gap.Review != "" || len(gap.Needs) != 2 || gap.Needs[0].Offer != "" || gap.Needs[1].Offer != "Add linked transactions" {
		t.Fatal(gap)
	}
	guided(t, h, &c, "begin", gap.Needs[1].Offer, 200)
	guided(t, h, &c, "activate", "", 200)
	guided(t, h, &c, "status", "", 200)
	guided(t, h, &c, "begin", "Review category spending chart", 422)
	ops := command{Workspace: c.Workspace, Vault: c.Vault, Revision: c.Revision, Issuer: issuers[0]}
	run := func(action string) response {
		ops.Action = action
		r := call(t, h, ops, 200)
		ops.Revision, ops.Scope = r.Revision, r.Scope
		if p := r.Sources[ops.Issuer.Account]; p != nil {
			ops.Preview, ops.Review = p.Preview, r.Review
		}
		return r
	}
	for _, action := range []string{"open", "explore", "test", "keep"} {
		run(action)
	}
	ops.Mode = "ask"
	run("source")
	run("replay")
	ops.ID = run("import").Records[0].ID
	ops.Mode, ops.Values = "include", map[string]string{"ref": "a1"}
	run("link-charge")
	guided(t, h, &c, "status", "", 200)
	if n := guided(t, h, &c, "needs", "", 200); n.Needs[1].Offer != "" {
		t.Fatal(n)
	}
	ops.Values["category"] = "private-marker"
	before := run("link-charge")
	guided(t, h, &c, "status", "", 200)
	q := guided(t, h, &c, "needs", "", 200)
	if q.Needs[1].Offer != "Review category spending chart" || q.Review != "" || before.Active.Analysis {
		t.Fatal(q)
	}
	guided(t, h, &c, "begin", q.Needs[1].Offer, 200)
	ops.Mode = "unlink"
	run("link-charge")
	guided(t, h, &c, "activate", "", 409)
	guided(t, h, &c, "status", "", 200)
	guided(t, h, &c, "resume", "", 422)
	guided(t, h, &c, "cancel", "", 200)
	ops.Mode = "include"
	run("link-charge")
	guided(t, h, &c, "status", "", 200)
	guided(t, h, &c, "begin", q.Needs[1].Offer, 200)
	guided(t, h, &c, "activate", "", 200)
	after := run("open")
	if !after.Active.Analysis || after.Sources[ops.Issuer.Account].Mode != "off" || !reflect.DeepEqual(before.Records, after.Records) {
		t.Fatal(after)
	}
}

func TestRollbackKeepsNewFieldsAndChildCorrections(t *testing.T) {
	h, c := fixture(t)
	guided(t, h, &c, "begin", "Track books with author and price", 200)
	guided(t, h, &c, "activate", "", 200)
	guided(t, h, &c, "status", "", 200)
	guided(t, h, &c, "begin", "Add linked loans", 200)
	guided(t, h, &c, "revise", "Add field edition", 200)
	guided(t, h, &c, "revise", "Add grouped charts", 200)
	guided(t, h, &c, "activate", "", 200)
	c.Action = "save"
	c.Values = map[string]string{"Name": "Book", "Author": "", "Price": "", "Edition": "Second"}
	parent := call(t, h, c, 200)
	c.Revision, c.Parent, c.Collection = parent.Revision, parent.Records[0].ID, "Loans"
	c.Values = map[string]string{"Name": "Reader", "Category": "", "Returned": "false", "Due date": ""}
	child := call(t, h, c, 200)
	c.Revision, c.ID = child.Revision, child.Children["Loans"][0].ID
	c.Values["Due date"] = "2030-02-03"
	before := call(t, h, c, 200)
	c = command{Workspace: c.Workspace, Vault: c.Vault, Revision: before.Revision, Action: "rollback"}
	p := call(t, h, c, 200)
	if p.Proposal.Analysis || len(p.Changes) != 1 || p.Review == "" {
		t.Fatal(p)
	}
	c.Action, c.Proposal, c.Review = "apply", p.Proposal, p.Review
	after := call(t, h, c, 200)
	if !reflect.DeepEqual(after.Children, before.Children) || !reflect.DeepEqual(after.Records, before.Records) || !after.Children["Loans"][0].Corrected || len(after.Active.Related) != 1 {
		t.Fatal(after)
	}
}
