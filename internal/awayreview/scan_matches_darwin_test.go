package awayreview

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func matchRequest(t *testing.T, s *Service, run session, name string) Request {
	t.Helper()
	v := scanDo(t, s, Request{Action: "scan-report", Review: run.ID})
	for _, item := range v.Matches.Items {
		if item.Name == name {
			return Request{Action: "scan-inspect", Review: run.ID, Citation: &item.Ref}
		}
	}
	t.Fatalf("no match for %s: %+v", name, v.Matches)
	return Request{}
}

func TestQuestionReportKeepsPassagesPrivateAndSeparatesGaps(t *testing.T) {
	s, _, _ := questionFixture(t)
	run := runQuestion(t, s, "tax", taxQuestion(), true)
	v := scanDo(t, s, Request{Action: "scan-report", Review: run.ID})
	p := v.Folders[0].Progress
	if !v.References.Incomplete || p.Unreadable != 1 || p.Unsupported != 1 || len(v.Matches.Items) != 2 {
		t.Fatal(v.Matches, p)
	}
	for _, view := range []View{v, historyView(t, s, run.ID), scanDo(t, s, Request{Action: "summary"})} {
		data, _ := json.Marshal(view)
		if strings.Contains(string(data), "Deductible") || (!view.Scan && view.Matches != nil) {
			t.Fatal(string(data))
		}
	}
	if historyView(t, s, run.ID).Matches != nil {
		t.Fatal("question entered general report")
	}
	r := matchRequest(t, s, run, "paper.txt")
	item := scanDo(t, s, r).Matches.Items[0]
	if !item.Text || len(item.Filename) != 0 || len(item.Quotes) != 2 || item.Quotes[1].Number != 2 {
		t.Fatal(item)
	}
	other := matchRequest(t, s, run, "2025-tax-invoice.txt")
	item = scanDo(t, s, other).Matches.Items[0]
	if item.Text || len(item.Quotes) != 0 || len(item.Filename) != 3 {
		t.Fatal(item)
	}
	other.Citation.Stamp = r.Citation.Stamp
	rejectScan(t, s, other)
	rejectScan(t, s, Request{Action: "scan-report", Review: run.ID, Citation: r.Citation})
	rejectScan(t, s, Request{Action: "scan-inspect", Review: run.ID})
	if _, err := s.Do(t.Context(), "other", r); err == nil {
		t.Fatal("another owner inspected a private match")
	}
	second := runQuestion(t, s, "none", &Criteria{Keywords: []string{"missing"}}, true)
	if current := scanDo(t, s, Request{Action: "scan-report", Review: second.ID}); len(current.Matches.Items) != 0 || !current.References.Incomplete {
		t.Fatal(current)
	}
	r.Review = second.ID
	rejectScan(t, s, r)
	// An unchanged version still has its own historical support, not the
	// newer question's results. Inspection must obtain a current stamp.
	old := matchRequest(t, s, run, "paper.txt")
	if len(scanDo(t, s, old).Matches.Items[0].Quotes) != 2 {
		t.Fatal("lost valid historical evidence")
	}
}

func TestQuestionRefusesStaleEvidenceEvenInHistory(t *testing.T) {
	for _, changeName := range []string{"exclude", "manager", "replace", "forget", "depth", "forget-all"} {
		t.Run(changeName, func(t *testing.T) {
			s, scope, dir := questionFixture(t)
			run := runQuestion(t, s, "tax", taxQuestion(), true)
			inspect := matchRequest(t, s, run, "paper.txt")
			report := Request{Action: "scan-report", Review: run.ID}
			switch changeName {
			case "exclude":
				scope.Root.Exclude = append(scope.Root.Exclude, "paper.txt")
			case "manager":
				scope.Instance = "new"
			case "replace":
				path := filepath.Join(dir, "paper.txt")
				if err := os.Rename(path, path+".original"); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte("Invoice for tax year 2025"), 0600); err != nil {
					t.Fatal(err)
				}
			case "forget":
				q := FileRequest{Key: "documents", Workspace: scope.Workspace}
				q.Ref = fileNamed(t, s, q, "paper.txt").Ref
				change(t, s, q, FileEdit{Action: "forget"})
			case "depth":
				next := runQuestion(t, s, "names", taxQuestion(), false)
				v := scanDo(t, s, Request{Action: "scan-report", Review: next.ID})
				if !v.References.Incomplete || len(v.Matches.Items) != 1 || v.Matches.Items[0].Text {
					t.Fatal(v)
				}
			case "forget-all":
				scanDo(t, s, Request{Action: "forget", Revision: s.revision})
			}
			rejectScan(t, s, inspect)
			if strings.HasPrefix(changeName, "forget") {
				var n int
				if err := s.db.QueryRow(`SELECT count(*) FROM away_scan_hits WHERE path='paper.txt'`).Scan(&n); err != nil || n != 0 {
					t.Fatal(n, err)
				}
			}
			if changeName == "forget-all" {
				rejectScan(t, s, report)
				return
			}
			v := scanDo(t, s, report)
			data, _ := json.Marshal(v)
			if strings.Contains(string(data), "paper.txt") || !v.Matches.Limited {
				t.Fatal(string(data))
			}
		})
	}
}

func TestQuestionMatchPages(t *testing.T) {
	s, _, dir := folderFixture(t)
	for i := 0; i <= matchPage; i++ {
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("item-%d.txt", i)), []byte("note"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	run := runQuestion(t, s, "items", &Criteria{Keywords: []string{"item"}}, false)
	r := Request{Action: "scan-report", Review: run.ID}
	first := scanDo(t, s, r).Matches
	if len(first.Items) != matchPage || first.Next != matchPage {
		t.Fatal(first)
	}
	r.MatchOffset = first.Next
	second := scanDo(t, s, r).Matches
	if len(second.Items) != 1 || second.Next != 0 || second.Offset != first.Next {
		t.Fatal(second)
	}
	r.MatchOffset = 1
	rejectScan(t, s, r)
}
