package awayreview

import (
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/fileparser"
	"github.com/johnjallday/ori-agent/internal/filesearch"
)

func taxQuestion() *Criteria {
	return &Criteria{Types: []string{"invoice"}, Keywords: []string{"tax"}, Dates: []string{"2025"}, DateMode: "tax"}
}

func TestScanQuestionRequiresExplicitBoundedCriteria(t *testing.T) {
	s, _ := fixture(t)
	s.host.Analyzer = func() Processor { t.Fatal("local question looked up a processor"); return Processor{} }
	v := scanDo(t, s, Request{Action: "scan-options"})
	r := Request{Action: "scan", Revision: v.Revision, Selected: []Selection{v.Folders[0].Selection}}
	for _, invalid := range []*Criteria{{}, {Keywords: []string{""}}, {Types: []string{strings.Repeat("a", 65)}}, {Dates: []string{"2025-02-29"}, DateMode: "issued"}, {Dates: []string{"2025"}, DateMode: "guess"}, {Keywords: make([]string, 13)}} {
		r.Criteria = invalid
		rejectScan(t, s, r)
	}
	r.Criteria = taxQuestion()
	r.Action = "activate"
	rejectScan(t, s, r)
	r.Action = "scan"
	ack := scanDo(t, s, r)
	paused := scanDo(t, s, Request{Action: "scan-pause", Revision: ack.Revision, Review: ack.Review})
	rejectScan(t, s, Request{Action: "scan-resume", Revision: paused.Revision, Review: ack.Review, Criteria: r.Criteria})
	run, err := s.load(t.Context(), "me")
	if err != nil || digest(run.Criteria) != digest(r.Criteria) || run.Selected[0].Contents {
		t.Fatal(run, err)
	}
}

func TestQuestionRequiresAllTermsAndSeparatesDateSources(t *testing.T) {
	f := filesearch.AwayFile{Path: "private/invoice.txt", Modified: time.Date(2025, 5, 1, 0, 0, 0, 0, time.UTC).UnixNano()}
	text := []fileparser.Passage{{Number: 1, Text: "Invoice AC-42"}, {Number: 2, Page: 4, Text: "Expenses for tax year 2025"}}
	criteria := taxQuestion()
	criteria.Identifiers = []string{"AC-42"}
	q := compileQuestion(criteria)
	if q.match(f, text[:1], false) != nil || q.match(f, nil, false) != nil {
		t.Fatal("modified date used as a tax year")
	}
	hit := q.match(f, text, false)
	if hit == nil || len(hit.Filename) != 0 || len(hit.Quotes) != 2 || hit.Quotes[1].Page != 4 {
		t.Fatal(hit)
	}
	criteria.DateMode = "issued"
	if compileQuestion(criteria).match(f, text, false) != nil {
		t.Fatal("tax year treated as an invoice date")
	}
	criteria.DateMode = "modified"
	if hit := compileQuestion(criteria).match(f, text, false); hit == nil || hit.Modified != "2025-05-01" {
		t.Fatal(hit)
	}
	f.Path = "2025-tax-invoice.txt"
	if hit := compileQuestion(taxQuestion()).match(f, nil, false); hit == nil || len(hit.Filename) != 3 || len(hit.Quotes) != 0 {
		t.Fatal(hit)
	}
}
