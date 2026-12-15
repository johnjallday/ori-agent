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

func TestSetupProgressSurvivesPausesAndPlanChanges(t *testing.T) {
	h, c := fixture(t)
	guided(t, h, &c, "begin", "Review four credit cards monthly", 200)
	guided(t, h, &c, "activate", "", 200)
	c.Action, c.Mode, c.Selected = "setup", "account", "Credit cards"
	c.Values = map[string]string{"name": "private-marker"}
	first := call(t, h, c, 200)
	call(t, h, c, 409)
	c.Revision = first.Revision
	call(t, h, c, 422)
	c.Selected = "Loans"
	call(t, h, c, 422)
	c.Mode = "pause"
	paused := call(t, h, c, 200)
	if !paused.Setup.Paused || len(paused.Setup.Accounts) != 1 || len(paused.Records) != 0 || paused.Setup.Scope[0].Count != 4 {
		t.Fatal(paused.Setup)
	}
	c.Revision, c.Mode = paused.Revision, "resume"
	c.Revision = call(t, h, c, 200).Revision
	c.Mode, c.Answers = "plan", []selection{{"Credit cards", 100}}
	call(t, h, c, 422)
	c.Answers = []selection{{"Credit cards", 2}}
	changed := call(t, h, c, 200)
	if changed.Setup.Paused || !reflect.DeepEqual(first.Setup.Accounts, changed.Setup.Accounts) || changed.Setup.Scope[0].Count != 2 {
		t.Fatal(changed.Setup)
	}
	guided(t, h, &c, "status", "", 200)
	guided(t, h, &c, "customize", "", 200)
}

func TestCheckingAndSavingsExcludeCardsInDraftAndSetup(t *testing.T) {
	h, c := fixture(t)
	preview := guided(t, h, &c, "begin", "Review checking and savings only, no credit cards", 200)
	if preview.Proposal == nil || !preview.Proposal.DepositsOnly || len(preview.Brief.Scope) != 2 {
		t.Fatal(preview)
	}
	guided(t, h, &c, "activate", "", 200)
	c.Action, c.Mode, c.Selected = "setup", "account", "Credit cards"
	c.Values = map[string]string{"name": "Not selected"}
	call(t, h, c, 422)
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
