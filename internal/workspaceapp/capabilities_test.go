package workspaceapp

import (
	"reflect"
	"testing"
)

func TestDesignEntryOffersOnlyReviewableChanges(t *testing.T) {
	h, c := fixture(t)
	if len(guided(t, h, &c, "status", "", 200).EditOptions) > 0 {
		t.Fatal("no active design")
	}
	guided(t, h, &c, "begin", "Review credit cards monthly", 200)
	guided(t, h, &c, "activate", "", 200)
	r := guided(t, h, &c, "status", "", 200)
	if !reflect.DeepEqual(r.EditOptions, []string{"Add a dashboard", "Add linked transactions", "Add upcoming payments chart", "Put unfinished entries first"}) || r.Proposal != nil || r.Brief != nil {
		t.Fatal(r)
	}
	for _, change := range r.EditOptions {
		preview := guided(t, h, &c, "begin", change, 200)
		if preview.Review == "" || len(preview.Changes) == 0 {
			t.Fatal("edit bypassed review")
		}
		if len(guided(t, h, &c, "status", "", 200).EditOptions) > 0 {
			t.Fatal("must resume pending draft")
		}
		guided(t, h, &c, "cancel", "", 200)
	}
	guided(t, h, &c, "begin", "Put unfinished entries first", 200)
	guided(t, h, &c, "activate", "", 200)
	if got := guided(t, h, &c, "status", "", 200).EditOptions; !reflect.DeepEqual(got, []string{"Use a list instead", "Add linked transactions", "Add upcoming payments chart"}) {
		t.Fatal(got)
	}
}

func TestEquivalentStatementGoalsUseTheSameWorkingDesign(t *testing.T) {
	for _, tc := range []struct{ start, clarification string }{
		{"I have four credit cards. Help me review them every month, see what I still owe, and spot subscriptions that got more expensive.", ""},
		{"I want to manage my personal finances.", "I have four credit cards. Help me review them every month, see what I still owe, and spot subscriptions that got more expensive."},
		{"Help me review my four credit cards each month", ""},
		{"Create a workspace to review credit card statements monthly.", ""},
		{"Track household things", "Review four credit cards monthly"},
	} {
		h, c := fixture(t)
		q := guided(t, h, &c, "begin", tc.start, 200)
		if tc.clarification != "" {
			q = guided(t, h, &c, "answer", tc.clarification, 200)
		}
		if q.Review == "" || q.Proposal == nil || !q.Proposal.Statements || q.Proposal.Requires.Frequency != "monthly" || !reflect.DeepEqual(q.Proposal.Fields, statementFields) {
			t.Fatalf("%s: %+v", tc.start, q)
		}
	}
}

func TestTimingConflictAndChangingAnEditedCollectionRequireAChoice(t *testing.T) {
	h, c := fixture(t)
	guided(t, h, &c, "begin", "Track projects with due dates and a dashboard", 200)
	prior := guided(t, h, &c, "revise", "Add field author", 200)
	q := guided(t, h, &c, "revise", "Review credit cards monthly", 200)
	if q.Focus != "switch" || q.Review != "" {
		t.Fatal(q)
	}
	kept := guided(t, h, &c, "answer", "Keep current design", 200)
	if !reflect.DeepEqual(prior.Proposal, kept.Proposal) {
		t.Fatal("lost edits")
	}
	guided(t, h, &c, "revise", "Review credit cards monthly", 200)
	next := guided(t, h, &c, "answer", "Switch to statement review", 200)
	if !next.Proposal.Statements || !next.Proposal.Dashboard || next.Proposal.Requires.Frequency != "monthly" {
		t.Fatal(next)
	}
	q = guided(t, h, &c, "revise", "Daily and monthly", 200)
	if q.Focus != "timing" || q.Review != "" {
		t.Fatal(q)
	}
	q = guided(t, h, &c, "answer", "Monthly", 200)
	if q.Proposal.Requires.Frequency != "monthly" {
		t.Fatal(q)
	}
}

func TestNeedsArePrivateBoundedAndSurviveReviewWithoutActivatingAnything(t *testing.T) {
	h, c := fixture(t)
	calls := scriptInterview(t, h, &c)
	guided(t, h, &c, "begin", "Review my credit cards monthly", 200)
	for _, text := range []string{"Connect my bank private-marker and add a spending chart", "Add a chart of spending by category"} {
		r := guided(t, h, &c, "revise", text, 200)
		if len(r.Needs) != 2 || r.Proposal.Dashboard {
			t.Fatal(r)
		}
	}
	c.Need = &need{"bank", "private-marker", "Later"}
	guided(t, h, &c, "needs", "", 422)
	c.Need.Title = "Live bank connection"
	r := guided(t, h, &c, "needs", "", 200)
	if r.Needs[0].Status != "Later" {
		t.Fatal(r)
	}
	c.Need = nil
	guided(t, h, &c, "activate", "", 200)
	if !guided(t, h, &c, "status", "", 200).HasNeeds {
		t.Fatal("lost needs")
	}
	guided(t, h, &c, "begin", "Add dashboard", 200)
	guided(t, h, &c, "cancel", "", 200)
	if len(guided(t, h, &c, "needs", "", 200).Needs) != 2 {
		t.Fatal("lost saved needs on discard")
	}
	c.Need = &need{ID: "bank", Status: "Forget"}
	if len(guided(t, h, &c, "needs", "", 200).Needs) != 1 {
		t.Fatal("forget failed")
	}
	c.Need = nil
	q := guided(t, h, &c, "begin", "Add a live bank connection", 200)
	if q.Review != "" || q.ID != "" || len(q.Needs) != 2 {
		t.Fatal("gap offered activation")
	}
	c.Action = "open"
	state := call(t, h, c, 200)
	if state.Revision != 1 || state.Active.Dashboard || len(state.Sources)+len(state.Records) != 0 || state.Routine != nil || calls.Load() != 0 {
		t.Fatal("side effects")
	}
}
