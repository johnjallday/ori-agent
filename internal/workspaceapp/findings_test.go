package workspaceapp

import (
	"slices"
	"testing"
	"time"
)

func TestFindingsReopenOnlyChangedEvidence(t *testing.T) {
	s := statementState(t)
	now := time.Now()
	charges := []Charge{{"1", "Annual fee", "2030-02-04", 350, false}, {"2", "Interest charge", "2030-02-05", 210, false}, {"3", "Cafe", "2030-02-06", 555, false}, {"4", "Cafe", "2030-02-06", 555, false}, {"5", "Pending fee", "2030-02-04", 100, true}, {"6", "Fee payment", "2030-02-04", 400, false}}
	r := sampleBill("Red", "2030-02", charges...)
	s.Records = []Record{r}
	list := s.reviewList(now)
	if len(list.Findings) != 3 || list.Gaps[r.ID] == "" {
		t.Fatal(list)
	}
	prior := sampleBill("Red", "2030-01", Charge{"1", "Store", "2030-01-02", 555, false})
	s.Records = append(s.Records, prior)
	items := s.reviewList(now).Findings
	if len(items) != 4 || !slices.ContainsFunc(items, func(f finding) bool { return f.Kind == "Unfamiliar merchant" && len(f.Sources) == 2 }) {
		t.Fatal(items)
	}
	for _, f := range items {
		if err := s.reviewFinding(command{ID: f.ID, Values: map[string]string{"status": "dismissed"}}, now); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := r.mergePurchases(charges, &sourceEvent{Source: "CSV"}, false); err != nil {
		t.Fatal(err)
	}
	r.Updated = now
	for _, f := range s.reviewList(now).Findings {
		if f.Status != "dismissed" {
			t.Fatal("replay reopened decision", f)
		}
	}
	changed := charges[0]
	changed.Cents++
	for range 2 {
		if _, err := r.mergePurchases([]Charge{changed}, &sourceEvent{Source: "CSV"}, false); err != nil {
			t.Fatal(err)
		}
	}
	if r.Evidence.Alternatives[changed.Ref] != 1 || r.Evidence.Charges[0] == changed {
		t.Fatal("conflict overwrote source or repeated")
	}
	for _, f := range s.reviewList(now).Findings {
		if (f.Kind == "Fee") != (f.Status == "") {
			t.Fatal("wrong decision reopened", f)
		}
	}
	if err := s.reviewFinding(command{ID: items[0].ID, Values: map[string]string{"status": "acknowledged"}}, now); err == nil {
		t.Fatal("accepted stale finding")
	}
	r.Evidence.Links = map[string]chargeLink{"4": {Posting: charges[3], Excluded: true}}
	for _, f := range s.reviewList(now).Findings {
		if f.Kind == "Possible duplicate" {
			t.Fatal("excluded duplicate shown")
		}
	}
}

func TestSpendingSignalRequiresComparableCategory(t *testing.T) {
	s := statementState(t)
	s.Active.Transactions = true
	for i, month := range []string{"2030-01", "2030-02"} {
		c := Charge{"1", "Shop", month + "-02", int64(5000 + 2500*i), false}
		r := sampleBill("Red", month, c)
		r.Evidence.Links = map[string]chargeLink{"1": {Posting: c, Category: "Books"}}
		s.Records = append(s.Records, r)
	}
	list := s.reviewList(time.Now())
	if len(list.Findings) != 1 || list.Findings[0].Kind != "Spending increase" {
		t.Fatal(list)
	}
	s.Records[0].Evidence.ConfirmedAt = nil
	if len(s.reviewList(time.Now()).Findings) != 0 {
		t.Fatal("projected incomplete period")
	}
}

func TestLocalClassificationsAndDatedFindings(t *testing.T) {
	now := time.Date(2030, 4, 1, 0, 0, 0, 0, time.UTC)
	r := Record{ID: "r", Values: map[string]string{"Name": "Orchard", "Returned": "false", "Due date": "2030-03-15", "Borrowed date": "2030-01-01"}}
	s := State{Active: &Design{Collection: "Loans", Fields: []Field{{"Name", "text", true}}}, Records: []Record{r}}
	teachRule(t, &s, r, "", "classification", "Library", "workspace", "apply")
	if s.localLabels()["r"].Value != "Library" || len(s.reviewList(now).Findings) != 1 {
		t.Fatal("missed long loan")
	}
	r.Values["Returned"] = "true"
	if len(s.reviewList(now).Findings) != 0 {
		t.Fatal("returned loan")
	}
	project := Record{ID: "p", Values: map[string]string{"Name": "Orchard"}}
	music := State{Active: &Design{Collection: "Music projects", Fields: s.Active.Fields}, Records: []Record{project}, Children: map[string][]Record{"Sessions": {{ID: "x", Parent: "p", Values: map[string]string{"Name": "Orchard", "Date": "2030-01-01"}}}}}
	if len(music.localLabels()) != 0 {
		t.Fatal("cross-workspace label")
	}
	if err := music.preference(command{ID: "x", Collection: "Sessions", Values: map[string]string{"operation": "remember", "scope": "workspace", "effect": "apply", "field": "classification", "value": "Live"}}); err != nil {
		t.Fatal(err)
	}
	if len(music.localLabels()) != 1 || music.localLabels()["x"].Value != "Live" || len(music.reviewList(now).Findings) != 1 {
		t.Fatal("missing session classification or activity")
	}
	music.Children["Sessions"][0].Values["Date"] = ""
	if len(music.reviewList(now).Findings) != 0 {
		t.Fatal("guessed from missing dates")
	}
}
