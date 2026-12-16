package workspaceapp

import "testing"

func TestOwnerCoverageRequiresCurrentReviewedPurchases(t *testing.T) {
	for _, format := range []string{"CSV", "PDF"} {
		t.Run(format, func(t *testing.T) {
			s := statementState(t)
			s.Active.Transactions = true
			f := fileBill("Pine Green", "2030-05")
			f.Origin.Format = format
			save := func() {
				t.Helper()
				if _, err := s.importFile(command{File: f}); err != nil {
					t.Fatal(err)
				}
			}
			save()
			id := s.Records[0].ID
			mark := func() {
				t.Helper()
				if err := s.correct(command{ID: id, Action: "reviewed"}); err != nil {
					t.Fatal(err)
				}
			}
			confirm := command{ID: id, Values: map[string]string{"checked": "all-purchases"}}
			mark()
			if s.confirmCoverage(confirm) == nil {
				t.Fatal("pending charge accepted")
			}
			f.Rows[0]["Status"] = "posted"
			save()
			if s.confirmCoverage(confirm) == nil {
				t.Fatal("unreviewed evidence accepted")
			}
			mark()
			if s.facts(s.Records[0]).Coverage.Basis != "" {
				t.Fatal("review granted coverage")
			}
			if err := s.confirmCoverage(confirm); err != nil {
				t.Fatal(err)
			}
			save()
			r := s.Records[0]
			if s.facts(r).Coverage.Basis != "owner" || r.Values["Reviewed"] != "true" {
				t.Fatal("identical replay invalidated confirmation")
			}
			if n, _ := r.remaining(); n != 12000 {
				t.Fatal("confirmation affected debt")
			}
			if err := s.correct(command{ID: id, Action: "due", Values: map[string]string{"Due date": "2030-06-21"}}); err != nil {
				t.Fatal(err)
			}
			if r.Evidence.ConfirmedAt != nil || s.facts(r).Coverage.Basis != "" {
				t.Fatal("correction kept owner coverage")
			}
			mark()
			if err := s.confirmCoverage(confirm); err != nil {
				t.Fatal(err)
			}
			save()
			mark()
			if s.confirmCoverage(confirm) == nil {
				t.Fatal("conflicting amount/date accepted")
			}
		})
	}
}

func TestPaymentAndBalanceRowsCannotBecomeSpending(t *testing.T) {
	s := statementState(t)
	s.Active.Transactions = true
	f := fileBill("Oak", "2030-05")
	for i, name := range []string{"Online Payment Received", "Statement balance"} {
		f.Rows[i]["Merchant"] = name
		f.Rows[i]["Status"] = "posted"
	}
	if _, err := s.importFile(command{File: f}); err != nil {
		t.Fatal(err)
	}
	r := s.Records[0]
	for _, p := range s.facts(r).Postings {
		if p.Status != "Not a purchase" || s.linkCharge(command{ID: r.ID, Mode: "include", Values: map[string]string{"ref": p.Ref}}) == nil {
			t.Fatal("accepted non-purchase")
		}
	}
	if s.facts(r).Coverage.CanConfirm {
		t.Fatal("missing purchase set")
	}
}
