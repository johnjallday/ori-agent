package workspaceapp

import (
	"reflect"
	"testing"
)

func TestDiscoveryCardsAreOptionalValidatedLocalAnswers(t *testing.T) {
	h, c := fixture(t)
	calls := scriptInterview(t, h, &c)
	first := guided(t, h, &c, "begin", "I want to manage my personal finances.", 200)
	if first.Focus != "scope" || first.Proposal != nil || len(first.Options) < 5 {
		t.Fatal(first)
	}
	for _, bad := range [][]selection{{{"Approve", 0}}, {{"Credit cards", -1}}, {{"Subscriptions", 1}}, {{"Credit cards", 1}, {"Credit cards", 4}}} {
		c.Answers = bad
		guided(t, h, &c, "answer", "", 422)
	}
	c.Answers = []selection{{"Credit cards", 4}, {"Checking accounts", 1}, {"Savings accounts", 1}}
	goals := guided(t, h, &c, "answer", "", 200)
	if !reflect.DeepEqual(goals.Brief.Scope, c.Answers) || goals.Focus != "priorities" || goals.Review != "" {
		t.Fatal(goals)
	}
	c.Answers = []selection{{"Monthly statement review", 0}, {"Payment tracking", 0}, {"Subscription monitoring", 0}}
	preview := guided(t, h, &c, "answer", "", 200)
	if calls.Load() != 0 || preview.Review == "" || !preview.Proposal.Statements || len(preview.Brief.Priorities) != 3 || preview.Proposal.Requires.Frequency != "monthly" {
		t.Fatal(preview)
	}
}

func TestPrivateBriefCorrectionsRequireCurrentOwnerAndVersion(t *testing.T) {
	h, c := fixture(t)
	calls := scriptInterview(t, h, &c)
	guided(t, h, &c, "begin", "Review four credit cards monthly", 200)
	guided(t, h, &c, "revise", "Also include two bank accounts", 200)
	stale := c
	guided(t, h, &c, "revise", "Change four cards to three", 200)
	guided(t, h, &stale, "activate", "", 409)
	guided(t, h, &c, "revise", "Account number 1234567", 422)
	next := guided(t, h, &c, "resume", "", 200)
	if !reflect.DeepEqual(next.Brief.Scope, []selection{{"Credit cards", 3}, {"Bank accounts", 2}}) || !next.Proposal.Statements || calls.Load() != 0 {
		t.Fatal(next)
	}
	other := c
	other.Workspace = "other"
	guided(t, h, &other, "status", "", 403)
	other.Workspace = "two"
	if got := guided(t, h, &other, "status", "", 200); got.Brief != nil || got.ID != "" {
		t.Fatal(got)
	}
	if got := guided(t, h, &c, "status", "", 200); got.Brief != nil {
		t.Fatal("brief in status")
	}
	guided(t, h, &c, "cancel", "", 200)
	if got := guided(t, h, &c, "status", "", 200); got.ID != "" {
		t.Fatal("draft not cancelled")
	}
	if err := h.Vault.Lock(t.Context(), c.Vault); err != nil {
		t.Fatal(err)
	}
	guided(t, h, &c, "status", "", 423)
}

func TestLocalDiscoveryStillAcceptsNewManualFields(t *testing.T) {
	for _, item := range []struct{ goal, answer string }{{"Track library loans with due dates", "Shelf code"}, {"Track music production projects", "Mix reference"}} {
		h, c := fixture(t)
		guided(t, h, &c, "begin", item.goal, 200)
		d := guided(t, h, &c, "answer", item.answer, 200).Proposal
		if d.Statements || d.Fields[len(d.Fields)-1].Name != item.answer {
			t.Fatal(d)
		}
	}
}

func TestDiscoveryWithoutAdvisorHasManualChoices(t *testing.T) {
	h, c := fixture(t)
	q := guided(t, h, &c, "begin", "Track music projects", 200)
	if q.Interview.Collection != "Music projects" || len(q.Options) == 0 {
		t.Fatal(q)
	}
	c.Answers = []selection{{"Status", 0}, {"Due date", 0}}
	d := guided(t, h, &c, "answer", "", 200).Proposal
	if d.first("date") != "Due date" || d.Statements {
		t.Fatal(d)
	}
	c.Answers = nil
	guided(t, h, &c, "cancel", "", 200)
	guided(t, h, &c, "begin", "Manage my finances", 200)
	q = guided(t, h, &c, "answer", "four cards and two bank accounts", 200)
	if q.Focus != "priorities" || !reflect.DeepEqual(q.Brief.Scope, []selection{{"Credit cards", 4}, {"Bank accounts", 2}}) {
		t.Fatal(q)
	}
	if guided(t, h, &c, "answer", "Not sure", 200).Proposal == nil {
		t.Fatal("no local default")
	}
}
