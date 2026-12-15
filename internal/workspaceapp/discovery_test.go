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
