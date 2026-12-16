package workspaceapp

import (
	"reflect"
	"slices"
	"testing"
)

func TestLayoutReviewPreservesCorrectionsWithoutRestoringGrants(t *testing.T) {
	h, c := fixture(t)
	guided(t, h, &c, "begin", "Review four credit cards monthly", 200)
	guided(t, h, &c, "activate", "", 200)
	ops := command{Workspace: c.Workspace, Vault: c.Vault, Revision: c.Revision, Issuer: issuers[0], Fields: columns}
	run := func(action string) response {
		ops.Action = action
		out := call(t, h, ops, 200)
		ops.Revision, ops.Scope = out.Revision, out.Scope
		if p := out.Sources[ops.Issuer.Account]; p != nil {
			ops.Preview, ops.Review = p.Preview, out.Review
		}
		return out
	}
	for _, action := range []string{"open", "observe", "steps", "test", "keep"} {
		run(action)
	}
	ops.Mode = "ask"
	run("source")
	ops.Zone, ops.At = "UTC", "09:00"
	run("schedule")
	ops.Values = map[string]string{"Account": "private-marker", "Period": "2030-06", "Due date": "2030-07-01", "Balance": "23", "Minimum": "7"}
	ops.ID = run("save").Records[0].ID
	guided(t, h, &c, "status", "", 200)
	guided(t, h, &c, "customize", "", 200)
	c.Edit = &layoutEdit{Section: "entry", Op: "hide"}
	v := guided(t, h, &c, "edit", "", 200)
	if !slices.Contains(v.Current.Sections, "entry") || !v.Proposal.HideEntry || len(v.Changes) != 1 {
		t.Fatal(v)
	}
	tampered := c
	changed := *c.Proposal
	changed.HideSummary = true
	tampered.Proposal = &changed
	guided(t, h, &tampered, "activate", "", 409)
	ops.Values = map[string]string{"Due date": "2030-07-03"}
	records := run("due").Records
	guided(t, h, &c, "activate", "", 409)
	if s := run("open"); s.Active.HideEntry || s.Routine == nil || !s.Records[0].Corrected {
		t.Fatal("stale apply affected state")
	}
	guided(t, h, &c, "status", "", 200)
	guided(t, h, &c, "resume", "", 200)
	guided(t, h, &c, "activate", "", 200)
	if s := run("open"); !s.Active.HideEntry || s.Routine != nil || s.Sources[ops.Issuer.Account].Mode != "off" || !reflect.DeepEqual(records, s.Records) {
		t.Fatal("layout activation did not preserve records and reset automation")
	}
	run("revoke")
	review := run("rollback")
	ops.Proposal, ops.Review = review.Proposal, review.Review
	s := run("apply")
	if s.Active.HideEntry || s.Routine != nil || len(s.Sources) != 0 || !reflect.DeepEqual(records, s.Records) {
		t.Fatal("rollback restored access or lost a correction")
	}
	ops.Proposal = s.Active
	ops.Proposal.Statements = false
	ops.Action = "propose"
	call(t, h, ops, 422)
}
