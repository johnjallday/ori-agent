package workspaceapp

import (
	"reflect"
	"strings"
	"testing"
)

func TestSetupUsesOnlyFirstReviewedBrief(t *testing.T) {
	h, c := fixture(t)
	guided(t, h, &c, "begin", "Review three credit cards monthly", 200)
	stale := c
	c.Answers = []selection{{"Credit cards", 4}, {"Checking accounts", 0}}
	guided(t, h, &c, "amend", "", 200)
	guided(t, h, &stale, "activate", "", 409)
	read := command{Vault: c.Vault, Workspace: c.Workspace, Action: "open"}
	if call(t, h, read, 200).Setup != nil {
		t.Fatal("preview saved a plan")
	}
	c.Answers = []selection{{"Credit cards", 8}}
	guided(t, h, &c, "activate", "", 200)
	want := &setupPlan{Scope: []selection{{"Credit cards", 4}, {"Checking accounts", 0}}, Priorities: []string{"Statement review"}, Timing: "monthly"}
	out := call(t, h, read, 200)
	if !reflect.DeepEqual(out.Setup, want) || len(out.Records)+len(out.Sources) != 0 || out.Routine != nil || out.ToolMode != "off" {
		t.Fatal(out)
	}
	pkg, err := out.pack(t.Context(), true)
	if err != nil || strings.Contains(string(pkg), "Checking") || strings.Contains(string(pkg), "priorities") {
		t.Fatal("setup leaked into blueprint", err)
	}
	guided(t, h, &c, "status", "", 200)
	guided(t, h, &c, "begin", "Add a dashboard", 200)
	guided(t, h, &c, "activate", "", 200)
	if !reflect.DeepEqual(call(t, h, read, 200).Setup, want) {
		t.Fatal("design change replaced setup")
	}
	read.Workspace = "two"
	if call(t, h, read, 200).Setup != nil {
		t.Fatal("plan crossed workspaces")
	}
	read.Workspace = "other"
	call(t, h, read, 403)
	read.Workspace = "one"
	if err := h.Vault.Lock(t.Context(), c.Vault); err != nil {
		t.Fatal(err)
	}
	call(t, h, read, 423)
}

func TestIndependentInstallHasNoInferredPlan(t *testing.T) {
	h, c := fixture(t)
	c.Action, c.Goal = "propose", "Review four credit cards monthly"
	proposal := call(t, h, c, 200)
	c.Action, c.Proposal, c.Review = "apply", proposal.Proposal, proposal.Review
	if out := call(t, h, c, 200); out.Setup != nil || !out.Active.Statements {
		t.Fatal(out)
	}
}
