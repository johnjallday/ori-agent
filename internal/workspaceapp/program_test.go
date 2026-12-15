package workspaceapp

import (
	"context"
	"testing"
	"time"
)

func TestWorkspaceAppProgramLimits(t *testing.T) {
	ctx := context.Background()
	d, e := localDesign("Track loans with due dates", nil)
	if e != nil {
		t.Fatal(e)
	}
	d, e = localDesign("Add a return form, dashboard and calculate 2 days early", &d)
	if e != nil {
		t.Fatal(e)
	}
	if output, e := d.test(ctx, true); e != nil || output != "5 days remaining" {
		t.Fatal(output, e)
	}
	if _, e := d.test(ctx, false); e == nil {
		t.Fatal("isolation bypass")
	}
	args := []string{"2030-06-01", "false"}
	now := time.Now()
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, e := d.Program.execute(cancelled, args, now); e == nil {
		t.Fatal("ran on cancellation")
	}
	for _, code := range [][]string{{"network"}, {"workspace"}, {"input0", "call"}, {"subtract"}, {"input0", "input0", "input0", "input0", "input0"}, make([]string, 17)} {
		d.Program.Code = code
		if _, e := d.Program.execute(ctx, args, now); e == nil {
			t.Fatal("accepted", code)
		}
	}
}
func TestWorkspaceAppRollbackPreservesRecordsNotAccess(t *testing.T) {
	h, c := fixture(t)
	apply := func(p response) {
		c.Action = "apply"
		c.Proposal, c.Review = p.Proposal, p.Review
		c.Revision = call(t, h, c, 200).Revision
		c.Proposal = nil
	}
	c.Action = "propose"
	c.Goal = "Track loans with due dates"
	apply(call(t, h, c, 200))
	c.Action = "propose"
	c.Goal = "Add return form and calculate days remaining"
	p := call(t, h, c, 200)
	h.Isolation = false
	c.Action = "apply"
	c.Proposal, c.Review = p.Proposal, p.Review
	call(t, h, c, 422)
	h.Isolation = true
	apply(p)
	c.Action = "tool"
	c.Mode = "ask"
	c.Revision = call(t, h, c, 200).Revision
	c.Action = "save"
	c.Values = map[string]string{"Name": "Atlas", "Due date": "2030-04-01", "Returned": "false"}
	out := call(t, h, c, 200)
	c.Revision = out.Revision
	c.ID = out.Records[0].ID
	c.Action = "complete"
	c.Revision = call(t, h, c, 200).Revision
	c.Action = "calculate"
	if call(t, h, c, 200).Results[c.ID] != "Complete" {
		t.Fatal("form did not contribute")
	}
	c.Action = "rollback"
	apply(call(t, h, c, 200))
	c.Action = "open"
	out = call(t, h, c, 200)
	if out.ToolMode != "off" || out.Active.Form != "" || out.Records[0].Values["Returned"] != "true" {
		t.Fatal(out)
	}
}
