package filesearch

import (
	"context"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/fileparser"
)

func TestAwayCitationsAreBoundedAndKeepPageNumbers(t *testing.T) {
	var o Observation
	o.understand("invoice 2035-01-01.pdf", fileparser.Reading{
		Status: "partial", Pages: 5, Missing: []int{2}, Unprocessed: 2,
		Passages: []fileparser.Passage{
			{Number: 1, Page: 1, Text: "Estimate for a garden bench. No other work."},
			{Number: 2, Page: 3, OCR: true, Text: strings.Repeat("庭", 500) + " Expires on 2031-03-12. " + strings.Repeat("木", 400)},
		},
	})
	u := o.Understanding
	if u.Summary != "Estimate for a garden bench." || o.Category != "estimate" || o.CategorySource != "text" || u.Sources["category"].Page != 1 || u.Missing[0] != 2 || u.Unprocessed != 2 || u.Pages != 5 || u.Passages != 2 {
		t.Fatal(o, u)
	}
	p := u.Sources["date:0"]
	if len(o.Dates) != 1 || o.Dates[0] != "Expires on 2031-03-12 · page 3 · OCR" || p.Number != 2 || p.Page != 3 || !p.OCR || !strings.Contains(p.Text, "Expires on 2031-03-12") || !utf8.ValidString(p.Text) || len([]rune(p.Text)) > 320 {
		t.Fatal(o.Dates, p)
	}
}

func TestAwayCitedReferenceRejectsPrefixesAndLegacyClips(t *testing.T) {
	for _, suffix := range []string{"-01", "-02", "/A", ".07", "B", "_01"} {
		var o Observation
		o.understand("a.txt", fileparser.Reading{Passages: []fileparser.Passage{{Number: 1, Text: "Project: OAK-413" + suffix}}})
		if o.Understanding.Reference != "" {
			t.Fatal(suffix, o.Understanding)
		}
	}
	var o Observation
	o.understand("a.txt", fileparser.Reading{Passages: []fileparser.Passage{{Number: 1, Text: "Project: OAK-413. Details"}}})
	if o.Understanding.CitedReference() != "OAK-413" {
		t.Fatal(o)
	}
	o.Understanding.ReferenceChecked = false
	if o.Understanding.CitedReference() != "" {
		t.Fatal("accepted a legacy prefix")
	}
}

func TestAwayCompleteReferenceAtPassageBoundary(t *testing.T) {
	var o Observation
	data := []byte(strings.Repeat("x", 987) + " Ref: OAK-4137.")
	o.understand("a.txt", fileparser.ReadLibraryFile(context.Background(), "a.txt", data))
	if u := o.Understanding; u.Reference != "OAK-4137" || u.Sources["reference"].Number != 2 {
		t.Fatal(u)
	}
}

func TestAwayExplicitExpirySurvivesEarlierDates(t *testing.T) {
	var o Observation
	o.understand("terms.pdf", fileparser.Reading{Pages: 2, Passages: []fileparser.Passage{
		{Number: 1, Page: 1, Text: "2020-02-01 2020-02-02 2020-02-03 2020-02-04 2020-02-05 2020-02-06 2020-02-07 2020-02-08"},
		{Number: 2, Page: 2, Text: "Expiry: 2032-11-01"},
	}})
	if len(o.Dates) != dateLimit || o.Dates[0] != "Expiry: 2032-11-01 · page 2" || o.Understanding.Sources["date:0"].Page != 2 {
		t.Fatal(o)
	}
}

func TestAwayUnreadablePDFStillReportsCoverage(t *testing.T) {
	var o Observation
	o.understand("scan.pdf", fileparser.Reading{Status: "unreadable", Pages: 72, Missing: []int{1, 2}, Unprocessed: 70})
	if u := o.Understanding; u == nil || u.Summary != "" || u.Pages != 72 || u.Unprocessed != 70 || len(u.Missing) != 2 || len(u.Sources) != 0 {
		t.Fatal(u)
	}
}

func TestAwayNoDatesFromMetadataOrAmbiguousText(t *testing.T) {
	var o Observation
	o.understand("Contract_due_2034-12-11.txt", fileparser.Reading{})
	if o.Understanding != nil || len(o.Dates) != 0 || o.CategorySource != "filename" || o.Category != "contract" {
		t.Fatal(o)
	}
	o.understand("other.txt", fileparser.Reading{Passages: []fileparser.Passage{{Number: 1, Text: "Due 2032-02-31, due 1/3/2031. Issued 3 May 2030. July 1, 2031. 2031-12-22. 2031-12-22."}}})
	if got := strings.Join(o.Dates, "; "); got != "Issued 3 May 2030 · passage 1; July 1, 2031 · passage 1; 2031-12-22 · passage 1" {
		t.Fatal(got)
	}
}
