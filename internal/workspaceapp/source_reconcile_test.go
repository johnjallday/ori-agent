package workspaceapp

import (
	"fmt"
	"strings"
	"testing"
)

func feedSample(posted int, amount, description string) string {
	return fmt.Sprintf(`{"connections":[{"name":"North","conn_id":"north"}],"errlist":[],"accounts":[{"conn_id":"north","id":"private-id","name":"Local name","currency":"USD","balance":"-987.65","balance-date":1750000000,"transactions":[{"id":"first","description":%q,"posted":%d,"transacted_at":1750000000,"amount":%q},{"id":"other","description":"Other","posted":1750000000,"amount":"-1.25"},{"id":"credit","description":"Payment","posted":1750000000,"amount":"15.00"}]}]}`, description, posted, amount)
}
func (f *sourceFixture) confirm(picks ...feedChoice) {
	f.t.Helper()
	f.Source.Choices = picks
	f.Mode = "check-feed"
	var result response
	f.run(200, &result)
	if len(result.Changes) != len(picks) || result.Review == "" {
		f.t.Fatal("missing review")
	}
	f.Review = result.Review
	f.Mode = "import-feed"
}
func (f *sourceFixture) accept(picks ...feedChoice) response {
	f.t.Helper()
	f.confirm(picks...)
	var out response
	f.run(200, &out)
	f.Revision = out.Revision
	return out
}
func TestSourceDeclineReviewReplayAndPosting(t *testing.T) {
	f := newSourceFixture(t)
	f.connect()
	f.body = feedSample(0, "-10.2500", "Books")
	preview := f.do("refresh", 200)
	if len(preview.Rows) != 3 || !preview.Rows[2].Skip || preview.Accounts[0].Balance != "-987.65" || preview.Accounts[1].Gap == "" {
		t.Fatal(preview)
	}
	f.Source.Choices = []feedChoice{{0, "", "new"}}
	f.do("check-feed", 422)
	f.Source.Choices = []feedChoice{{2, "2030-05", "new"}}
	f.do("check-feed", 422)
	choice := feedChoice{0, "2030-05", "new"}
	f.confirm(choice)
	f.do("decline", 200)
	f.Source.Review = preview.Review
	f.do("import-feed", 409)
	if out := f.open(); out.Revision != 1 || len(out.Records[1].Evidence.Charges) != 0 {
		t.Fatal("decline saved data")
	}
	f.do("status", 200)
	f.do("refresh", 200)
	f.confirm(choice)
	f.Source.Choices[0].Row = 1
	f.do("import-feed", 409)
	out := f.accept(choice)
	f.do("import-feed", 409)
	r := out.Records[1]
	if len(r.Evidence.Charges) != 1 || !r.Evidence.Charges[0].Pending || len(r.Evidence.Payments) != 0 || r.Values["Balance"] != "78.00" || r.Values["Due date"] != "2030-06-10" || r.Values["Minimum"] != "12.00" || r.Evidence.IssuerComplete || out.Facts[r.ID].Coverage.Basis != "" {
		t.Fatal("feed became statement evidence")
	}
	ref := r.Evidence.Charges[0].Ref
	f.Revision = call(t, f.Handler, command{Workspace: f.Workspace, Vault: f.command.Vault, Action: "merchant", Mode: "once", Revision: f.Revision, ID: r.ID, Values: map[string]string{"ref": ref, "merchant": "Corrected"}}, 200).Revision
	f.body = feedSample(1750000100, "-11.50", "Bookshop")
	f.do("status", 200)
	if !strings.Contains(f.do("refresh", 200).Rows[0].Label, "posted") {
		t.Fatal("missing transition")
	}
	f.Source.Choices = []feedChoice{choice}
	f.do("check-feed", 422)
	out = f.accept(feedChoice{0, "2030-05", "0"})
	r = out.Records[1]
	if len(r.Evidence.Charges) != 1 || r.Evidence.Charges[0].Pending || r.Evidence.Charges[0].Cents != 1150 || out.merchant(r, r.Evidence.Charges[0]) != "Corrected" {
		t.Fatal("posting or correction lost")
	}
	f.do("status", 200)
	if !f.do("refresh", 200).Rows[0].Skip {
		t.Fatal("duplicate on repeated read")
	}
}

func TestSourceIdentityAndCoverageSurviveRemapping(t *testing.T) {
	r := sampleBill("Card", "2030-05")
	r.Parent, r.Source = "a", "CSV"
	s := State{Active: &Design{Statements: true}, Records: []Record{r}}
	c := Charge{"sf-purchase", "Shop", "2030-05-01", 700, false}
	if _, err := s.importFeed([]feedRow{{Charge: c, Parent: "a"}}, []feedChoice{{0, "2030-05", "new"}}); err != nil {
		t.Fatal(err)
	}
	r.Values["Reviewed"] = "true"
	if facts := s.facts(r); facts.Coverage.CanConfirm || facts.Coverage.Basis != "" {
		t.Fatal("feed conferred complete coverage on a summary CSV")
	}
	rows := []feedRow{{Charge: c, Parent: "b"}}
	s.describeFeed(rows)
	if !rows[0].Skip {
		t.Fatal("reconnect allowed the same provider purchase on two accounts")
	}
}

func TestSourceOverlapRequiresIdentityInEitherDirection(t *testing.T) {
	for _, kind := range []string{"CSV", "PDF", "Manual"} {
		t.Run(kind, func(t *testing.T) {
			c := Charge{"file", "Store", "2030-05-01", 123, false}
			r := sampleBill("Card", "2030-05", c)
			r.Parent = "card"
			r.Source = kind
			if kind == "Manual" {
				r.Evidence.Charges = nil
				r.Manual = []manualExpense{{ID: "m", Date: c.Date, Merchant: c.Merchant, Cents: c.Cents}}
			}
			s := State{Active: &Design{Statements: true}, Records: []Record{r}}
			c.Ref = "sf-1"
			rows := []feedRow{{Charge: c, Parent: r.Parent}}
			s.describeFeed(rows)
			if len(rows[0].Matches) != 1 {
				t.Fatal("missed duplicate")
			}
			if _, err := s.importFeed(rows, []feedChoice{{0, "2030-05", "0"}}); err != nil {
				t.Fatal(err)
			}
			if len(r.Evidence.Charges)+len(r.Manual) != 1 {
				t.Fatal("double count")
			}
			s.describeFeed(rows)
			if !rows[0].Skip {
				t.Fatal("lost identity decision")
			}
		})
	}
	r := sampleBill("Card", "2030-05")
	r.Parent = "card"
	s := State{Active: &Design{Statements: true}, Records: []Record{r}}
	c := Charge{"sf-2", "Books", "2030-05-02", 700, false}
	if _, err := s.importFeed([]feedRow{{Charge: c, Parent: r.Parent}}, []feedChoice{{0, "2030-05", "new"}}); err != nil {
		t.Fatal(err)
	}
	file := c
	file.Ref = "other"
	if _, err := r.mergePurchases([]Charge{file}, &sourceEvent{Source: "PDF"}, false); err == nil {
		t.Fatal("silent file duplicate")
	}
	if _, err := r.mergePurchases([]Charge{c}, &sourceEvent{Source: "CSV"}, false); err != nil || len(r.Evidence.Charges) != 1 || r.Evidence.Origins[c.Ref] != "CSV" {
		t.Fatal("overlap not resolved")
	}
}
