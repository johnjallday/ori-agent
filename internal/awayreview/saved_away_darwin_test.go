package awayreview

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/llm"
)

func TestSavedAwayOnlyMatchesInConfirmedOverlap(t *testing.T) {
	s, docs, dir := folderFixture(t)
	home := filepath.Dir(dir)
	downloads := filepath.Join(home, "Downloads")
	if err := os.Mkdir(downloads, 0700); err != nil {
		t.Fatal(err)
	}
	for _, root := range []string{dir, downloads} {
		if err := os.WriteFile(filepath.Join(root, filepath.Base(root)+".txt"), []byte("Invoice for tax year 2025. Reference: PINE-422"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	fs := filesearch.Service{Options: filesearch.Options{DB: s.db, Policy: func() filesearch.Policy {
		return filesearch.Policy{Home: home, Protected: []string{filepath.Join(home, "Data")}}
	}}}
	other := *docs
	other.Workspace, other.Instance, other.Manager = "second", "second-seat", "Pine"
	var err error
	other.Root, err = fs.AwayRoot(t.Context(), "me", "downloads", nil)
	if err != nil {
		t.Fatal(err)
	}
	resolve := s.resolve
	s.resolve = func(ctx context.Context, owner, key string) (Scope, error) {
		if key == "downloads" {
			return other, nil
		}
		return resolve(ctx, owner, key)
	}
	d := taxScan()
	d.Folders = []string{"documents", "desktop"}
	d = saveDefinition(t, s, d)
	setup := scanDo(t, s, Request{Action: "view"})
	if len(setup.SavedScans) != 1 || setup.State != "" {
		t.Fatal(setup)
	}
	a, b := setup.Folders[0].Selection, setup.Folders[1].Selection
	a.Contents, b.Contents = true, true
	start := Request{Action: "activate", Revision: s.revision, SavedScan: &d.ScanRef, Selected: []Selection{b}}
	rejectScan(t, s, start)
	start.Selected = []Selection{a, b}
	report := finishSaved(t, s, start)
	if isScan(report.Review) || len(report.Folders) != 1 || len(report.Matches.Items) != 1 || report.Matches.Items[0].Name != "Documents.txt" || report.References.Count != 0 || !report.Matches.Comparison.Incomplete {
		t.Fatal(report, report.Matches)
	}
	var hits int
	if err := s.db.QueryRow(`SELECT count(*) FROM away_scan_hits`).Scan(&hits); err != nil || hits != 1 {
		t.Fatal(hits, err)
	}
	history := historyView(t, s, report.Review)
	data, _ := json.Marshal(history)
	if history.Matches != nil || len(history.Folders) != 2 || len(history.History) != 1 || history.Scan || !history.History[0].SavedScan || strings.Contains(string(data), d.Question) {
		t.Fatal(string(data))
	}
	ref := report.Matches.Items[0].Ref
	inspect := Request{Action: "scan-inspect", Review: report.Review, Citation: &ref}
	if len(scanDo(t, s, inspect).Matches.Items[0].Quotes) == 0 {
		t.Fatal("no saved visit citation")
	}
	if _, err := s.db.Exec(`DELETE FROM away_files WHERE path='Downloads.txt'`); err != nil {
		t.Fatal(err)
	}
	report = scanDo(t, s, Request{Action: "scan-report", Review: report.Review})
	if report.Matches.Limited || len(report.Matches.Items) != 1 {
		t.Fatal("unrelated Away deletion affected private results", report.Matches)
	}
	docs.Instance = "replaced"
	rejectScan(t, s, inspect)
	report = scanDo(t, s, Request{Action: "scan-report", Review: report.Review})
	if len(report.Matches.Items) != 0 || report.Folders[0].Problem == "" {
		t.Fatal(report)
	}
}

func TestSavedAwayUsesOnePausedVisitAndPinnedEdit(t *testing.T) {
	s, _, _ := folderFixture(t)
	d := saveDefinition(t, s, taxScan())
	r := savedRequest(t, s, d, true)
	r.Action = "activate"
	active := scanDo(t, s, r)
	paused := scanDo(t, s, Request{Action: "pause", Revision: active.Revision})
	r.Revision = paused.Revision
	rejectScan(t, s, r)
	r.Action = "scan"
	rejectScan(t, s, r)
	updated := d
	updated.Question = "A new question"
	updated.Criteria.DateMode = "issued"
	scanDo(t, s, Request{Action: "scan-save", Revision: s.revision, Definition: &updated})
	s.Close()
	next := New(s.db, s.resolve, s.host)
	defer next.Close()
	if got := scanDo(t, next, Request{Action: "summary"}); got.State != "paused" || got.Scan || next.worker != nil {
		t.Fatal(got)
	}
	scanDo(t, next, Request{Action: "resume", Revision: next.revision})
	endReview(t, next)
	v := historyView(t, next, "")
	if len(v.History) != 1 || v.History[0].Outcome != "interrupted" {
		t.Fatal(v)
	}
	private := scanDo(t, next, Request{Action: "scan-report", Review: v.Review})
	if private.Matches.Comparison.Question != d.Question || private.Matches.Criteria.DateMode != "tax" || !private.Matches.Comparison.Incomplete {
		t.Fatal(private)
	}
	r.Action, r.Revision = "activate", next.revision
	rejectScan(t, next, r)
}

func TestSavedAwayCategoryConsentDoesNotSendQuestion(t *testing.T) {
	s, _, dir := folderFixture(t)
	if err := os.WriteFile(filepath.Join(dir, "Paper.txt"), []byte("Invoice for tax year 2025."), 0600); err != nil {
		t.Fatal(err)
	}
	d := saveDefinition(t, s, taxScan())
	calls := 0
	s.host.Analyzer = func() Processor {
		return recordingProcessor(func(_ context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
			calls++
			if req.SystemPrompt != classify || len(req.Messages) != 1 || req.Messages[0].Content != `{"filename":"Paper.txt"}` {
				t.Error("unexpected disclosure")
			}
			return &llm.ChatResponse{Content: "Travel", FinishReason: "end_turn"}, nil
		})
	}
	r := savedRequest(t, s, d, true)
	r.Action = "activate"
	r.Selected[0].Share = "name"
	rejectScan(t, s, r)
	_, offer := s.processor()
	r.AI = &AIConsent{Proof: offer.Proof, Limit: offer.Maximum}
	v := finishSaved(t, s, r)
	if calls != 1 || len(v.Matches.Items) != 1 {
		t.Fatal(calls, v)
	}
	help := Request{Action: "scan-send", Revision: s.revision, Review: v.Review, Citation: &v.Matches.Items[0].Ref, Approval: offer.Proof}
	rejectScan(t, s, help)
	help.Action, help.Approval = "scan-preview", ""
	preview := scanDo(t, s, help).Help.Preview
	if preview == nil || strings.Contains(preview.Data, d.Question) || calls != 1 {
		t.Fatal(preview, calls)
	}
	endReview(t, s)
	ordinary := savedRequest(t, s, d, false)
	ordinary.Action, ordinary.SavedScan = "activate", nil
	start := scanDo(t, s, ordinary)
	if start.AI != nil || start.Folders[0].Share != "" {
		t.Fatal(start)
	}
	endReview(t, s)
	latest := historyView(t, s, "")
	if latest.History[0].SavedScan {
		t.Fatal(latest)
	}
	rejectScan(t, s, Request{Action: "scan-report", Review: latest.Review})
}
