package awayreview

import (
	"errors"
	"testing"
)

func scanDo(t *testing.T, s *Service, r Request) View {
	t.Helper()
	v, err := s.Do(t.Context(), "me", r)
	if err != nil {
		t.Fatalf("%s: %v", r.Action, err)
	}
	return v
}

func rejectScan(t *testing.T, s *Service, r Request) {
	t.Helper()
	if _, err := s.Do(t.Context(), "me", r); !errors.Is(err, ErrChanged) {
		t.Fatalf("%s: want conflict, got %v", r.Action, err)
	}
}

func TestScanRequiresCurrentPrivateSelection(t *testing.T) {
	s, scope := fixture(t)
	s.host.Analyzer = func() Processor { t.Fatal("scan looked up an AI provider"); return Processor{} }
	options := scanDo(t, s, Request{Action: "scan-options"})
	if len(options.Folders) != 3 || options.Folders[0].Contents || options.Folders[1].Problem == "" || options.Folders[1].Proof != "" {
		t.Fatal(options)
	}
	choice := options.Folders[0].Selection
	start := Request{Action: "scan", Revision: options.Revision, Selected: []Selection{choice}}
	shared := choice
	shared.Share = "name"
	for _, selected := range [][]Selection{nil, {choice, choice}, {shared}, {options.Folders[1].Selection}, {{Key: "/tmp", Proof: choice.Proof}}} {
		r := start
		r.Selected = selected
		rejectScan(t, s, r)
	}
	bad := start
	bad.AI = &AIConsent{}
	rejectScan(t, s, bad)
	if _, err := s.Do(t.Context(), "other", start); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	original := *scope
	for _, change := range []func(){
		func() { scope.Manager = "replacement" }, func() { scope.Instance = "new" },
		func() { scope.Root.Witness = "new" }, func() { scope.Workspace = "other" },
		func() { scope.Root.Exclude = append(scope.Root.Exclude, "private") },
	} {
		change()
		rejectScan(t, s, start)
		*scope = original
	}
	if s.worker != nil || scanDo(t, s, Request{Action: "summary"}).Saved {
		t.Fatal("an offer or invalid confirmation started work")
	}
	v := scanDo(t, s, start)
	if !v.Scan || v.State != "waiting" || v.Review == "" || v.Folders[0].Selection != choice || v.AI != nil {
		t.Fatal(v)
	}
	rejectScan(t, s, start)
	status := scanDo(t, s, Request{Action: "summary"})
	if !status.Scan || !status.KeepRunning || len(status.Folders) != 0 {
		t.Fatal(status)
	}
}

func TestScanDefaultsAfterContentReview(t *testing.T) {
	s, scope := fixture(t)
	deep := Selection{Key: "documents", Proof: scope.proof("me", "documents"), Contents: true}
	if err := s.save(t.Context(), "me", session{ID: "away", State: "complete", Selected: []Selection{deep}, KeepRunning: true}); err != nil {
		t.Fatal(err)
	}
	v := scanDo(t, s, Request{Action: "scan-options"})
	if v.Scan || v.Folders[0].Contents || v.Review != "away" {
		t.Fatal(v)
	}
	scanDo(t, s, Request{Action: "scan", Selected: []Selection{v.Folders[0].Selection}, Revision: v.Revision})
	var count int
	if err := s.db.QueryRow(`SELECT count(*) FROM away_history WHERE run='away' AND outcome='complete'`).Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
}
