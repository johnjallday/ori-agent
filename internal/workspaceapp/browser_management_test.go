package workspaceapp

import (
	"context"
	"slices"
	"strings"
	"testing"
)

func TestBrowserRevocationAndPauseInvalidatePreview(t *testing.T) {
	for _, mode := range []string{"revoke", "pause"} {
		t.Run(mode, func(t *testing.T) {
			f := savedBrowser(t)
			var preview, changed response
			f.run(200, &preview)
			f.Mode = mode
			f.run(200, &changed)
			if len(changed.Records) != 2 || mode == "revoke" && changed.Browser != nil || mode == "pause" && !changed.Browser.Paused {
				t.Fatal("did not preserve records and change access")
			}
			f.Mode, f.Review = "import", preview.Review
			f.run(409, nil)
			f.Revision = changed.Revision
			if mode == "revoke" {
				f.ID = ""
				f.run(409, nil)
				return
			}
			f.Mode = "read"
			f.run(422, nil)
			f.Mode = "resume"
			f.run(200, &changed)
			f.Mode, f.Revision = "import", changed.Revision
			f.run(409, nil)
		})
	}
}

func TestBrowserRevokeCancelsRunningRead(t *testing.T) {
	f := savedBrowser(t)
	f.browser.run = func(ctx context.Context, _ readingPlan) observation {
		other := *f
		other.Mode = "revoke"
		other.run(200, nil)
		if ctx.Err() == nil {
			t.Fatal("helper survived revocation")
		}
		return sampleReading()
	}
	f.run(409, nil)
	if out := f.open(); out.Browser != nil || len(out.Records[0].Evidence.Charges) > 0 {
		t.Fatal("late result saved")
	}
}

func TestBrowserLayoutStopAndReteach(t *testing.T) {
	f := savedBrowser(t)
	f.browser.run = func(_ context.Context, p readingPlan) observation {
		if p.Layout == 1 {
			return observation{Stop: "layout"}
		}
		o := sampleReading()
		o.Plan.Layout = 2
		return o
	}
	f.run(200, nil)
	out := f.open()
	if out.Browser.Failed == nil || out.Browser.Plan.Layout != 1 || len(out.Records[0].Evidence.Charges) > 0 {
		t.Fatal("layout failure not retained safely")
	}
	f.Action, f.Source, f.Mode = "browser", nil, "teach"
	var test, next response
	f.run(200, &test)
	f.Mode, f.Review = "keep", test.Review
	f.run(200, &next)
	if next.Browser.ID == f.ID || next.Browser.Plan.Layout != 2 || next.Browser.Failed != nil {
		t.Fatal("reteach failed")
	}
	f.Mode, f.Revision = "read", next.Revision
	f.run(409, nil)
	f.ID = next.Browser.ID
	f.run(200, nil)
}

func TestBrowserReconcileSkipsOverlapAndPreservesEvidence(t *testing.T) {
	for _, source := range []string{"Manual", "PDF", "CSV", bridgeSource, "pine.invalid", browserSource} {
		t.Run(source, func(t *testing.T) {
			f := savedBrowser(t)
			out := f.open()
			r := &out.Records[0]
			old := Charge{Ref: "ref", Date: "2030-05-12", Merchant: "Cedar Books", Cents: 1250}
			r.Source = source
			r.Evidence.Corrections = map[string]string{"ref": "Local correction"}
			r.Evidence.DueOverride = "2030-06-18"
			r.Evidence.IssuerComplete = source == "pine.invalid"
			if source == "Manual" {
				r.Manual = []manualExpense{{ID: "manual", Merchant: old.Merchant, Date: old.Date, Cents: old.Cents}}
			} else {
				r.Evidence.Charges = []Charge{old}
				r.Evidence.Origins = map[string]string{"ref": source}
			}
			for range 2 {
				lines, err := out.importReading(*out.Browser, sampleReading())
				if err != nil || !strings.Contains(strings.Join(lines, " "), "No additional purchase") {
					t.Fatal(lines, err)
				}
			}
			if len(r.Manual)+len(r.Evidence.Charges) != 1 || r.Evidence.Corrections["ref"] != "Local correction" || r.Source != source || r.Evidence.DueOverride != "2030-06-18" || r.Evidence.IssuerComplete != (source == "pine.invalid") || len(r.History) != 2 {
				t.Fatal("overwrote evidence or duplicated purchase")
			}
		})
	}
}

func TestBrowserCannotReplaceFileBackedLoan(t *testing.T) {
	state := State{Active: &Design{Collection: "Library loans", Fields: linkedCollection("Loans").Fields}}
	file := &fileRequest{Origin: fileOrigin{Format: "CSV", Count: 1}, Rows: []map[string]string{{"Source ID": "L1", "Name": "Original", "Due date": "2030-04-10", "Category": "History", "Returned": "true"}}}
	if _, err := state.reconcileRows(command{File: file}); err != nil {
		t.Fatal(err)
	}
	p := browserProcedure{Name: "Library loans", Plan: readingPlan{"library", 1, []string{"Loan ID", "Title", "Due date", "Returned"}}}
	o := observation{Plan: p.Plan, Values: map[string][]string{"Loan ID": {"L1", "L2"}, "Title": {"Replacement", "River"}, "Due date": {"2030-03-12", "2030-04-14"}, "Returned": {"false", "false"}}}
	lines, err := state.importReading(p, o)
	if err != nil || len(state.Records) != 2 || state.Records[0].Values["Name"] != "Original" || state.Records[0].Values["Returned"] != "true" || !strings.Contains(lines[0], "keep Original") {
		t.Fatal("overwrote file-backed loan", err)
	}
}

func TestBrowserReadIsInvalidAfterRevisionChangeOrReplacement(t *testing.T) {
	f := savedBrowser(t)
	var first, second response
	f.run(200, &first)
	f.run(200, &second)
	f.Mode, f.Review = "import", first.Review
	f.run(409, nil)
	f.Mode = "pause"
	var paused response
	f.run(200, &paused)
	f.Mode, f.Review = "import", second.Review
	f.run(409, nil)
	if f.open().Revision != paused.Revision {
		t.Fatal("stale review changed records")
	}
}

func TestBrowserFirstRequiresFileMatchBeforePromotion(t *testing.T) {
	out := savedBrowser(t).open()
	if _, err := out.importReading(*out.Browser, sampleReading()); err != nil {
		t.Fatal(err)
	}
	r := &out.Records[0]
	old := r.Evidence.Charges[0]
	file := old
	file.Ref = "file"
	file.Pending = false
	event := sourceEvent{Source: "CSV"}
	if _, err := r.mergePurchases([]Charge{file}, &event, false); err == nil {
		t.Fatal("unreviewed file overlap")
	}
	file.Ref = old.Ref
	if _, err := r.mergePurchases([]Charge{file}, &event, false); err != nil || !slices.Equal(r.Evidence.Charges, []Charge{file}) || r.Evidence.Origins[file.Ref] != "CSV" {
		t.Fatal("explicit file match failed")
	}
}
