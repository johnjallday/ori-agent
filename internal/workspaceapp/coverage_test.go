package workspaceapp

import (
	"strings"
	"testing"
	"time"
)

func TestInspectionAndCoverageAreSeparateDecisions(t *testing.T) {
	s := statementState(t)
	connect(t, &s, 0)
	refresh(t, &s, 0)
	r := s.Records[0]
	if err := s.correct(command{ID: r.ID, Action: "reviewed"}); err != nil {
		t.Fatal(err)
	}
	f := s.facts(r)
	if f.Coverage.Basis != "" || !strings.Contains(strings.Join(f.Coverage.Issues, " "), "Possible duplicate") || *f.Remaining != 10000 {
		t.Fatal(f)
	}
	refresh(t, &s, 0)
	r = s.Records[0]
	if r.Values["Reviewed"] != "true" {
		t.Fatal("replay invalidated inspection")
	}
	s.Active.Transactions = true
	for ref, mode := range map[string]string{"a2": "include", "a3": "exclude"} {
		if err := s.linkCharge(command{ID: r.ID, Mode: mode, Values: map[string]string{"ref": ref}}); err != nil {
			t.Fatal(err)
		}
	}
	if r.Values["Reviewed"] != "false" || s.facts(r).Coverage.Basis != "issuer" {
		t.Fatal("resolution did not separate coverage and inspection")
	}
	connect(t, &s, 2)
	refresh(t, &s, 2)
	gold := s.Records[1]
	s.Routine = &Routine{Zone: "UTC", Mode: "automatic"}
	s.notices(time.Now(), true)
	if !s.Wanted[gold.ID] {
		t.Fatal("covered but unreviewed statement lost")
	}
	if err := s.correct(command{ID: gold.ID, Action: "reviewed"}); err != nil {
		t.Fatal(err)
	}
	s.notices(time.Now(), false)
	if s.Wanted[gold.ID] || !s.Wanted[r.ID] {
		t.Fatal("resolved decision did not close")
	}
	if err := s.reportPayment(command{Parent: gold.ID, Values: map[string]string{"status": "reported", "date": "2030-05-12", "amount": "80", "ref": "pay3"}}); err != nil {
		t.Fatal(err)
	}
	if gold.Values["Reviewed"] != "false" || s.facts(gold).Coverage.Basis != "" {
		t.Fatal("conflicting amounts ignored")
	}
	s.notices(time.Now(), true)
	if !s.Wanted[gold.ID] || !s.Pending[gold.ID] {
		t.Fatal("no reminder for reopened review")
	}
}

func TestPendingAndConflictsSurviveInspectionAndReplay(t *testing.T) {
	s := statementState(t)
	file := fileBill("North", "2030-05")
	save := func() {
		if _, err := s.importFile(command{File: file}); err != nil {
			t.Fatal(err)
		}
	}
	save()
	correct := func(action string) {
		if err := s.correct(command{ID: s.Records[0].ID, Action: action}); err != nil {
			t.Fatal(err)
		}
	}
	correct("reviewed")
	if !strings.Contains(strings.Join(s.facts(s.Records[0]).Coverage.Issues, " "), "Pending · a1") {
		t.Fatal("pending treated as complete")
	}
	file.Rows[0]["Status"] = "posted"
	save()
	if s.Records[0].Values["Reviewed"] != "false" {
		t.Fatal("posting did not reopen inspection")
	}
	correct("reviewed")
	file.Statement["Balance"] = "555"
	file.Rows[0]["Amount"] = "30"
	save()
	if s.Records[0].Values["Reviewed"] != "false" {
		t.Fatal("material conflict ignored")
	}
	correct("reviewed")
	for range 10 {
		save()
	}
	if len(s.facts(s.Records[0]).Coverage.Issues) != 2 || s.Records[0].Values["Reviewed"] != "true" {
		t.Fatal("unresolved alternatives lost or replay reopened inspection")
	}
	correct("keep-evidence")
	save()
	if len(s.facts(s.Records[0]).Coverage.Issues) != 0 || s.Records[0].Values["Reviewed"] != "true" {
		t.Fatal("identical alternative reopened")
	}
}
