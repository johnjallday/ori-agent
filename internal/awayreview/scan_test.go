package awayreview

import (
	"context"
	"errors"
	"sync"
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

func TestScanAcknowledgesStartEvenIfProgressReadFails(t *testing.T) {
	s, _ := fixture(t)
	v := scanDo(t, s, Request{Action: "scan-options"})
	// Only the in-memory progress read fails; activation still commits.
	if _, err := s.db.Exec(`ALTER TABLE away_coverage RENAME TO missing_coverage`); err != nil {
		t.Fatal(err)
	}
	ack := scanDo(t, s, Request{Action: "scan", Revision: v.Revision, Selected: []Selection{v.Folders[0].Selection}})
	if s.worker == nil || s.worker.id != ack.Review || ack.State != "waiting" {
		t.Fatal(ack)
	}
	if _, err := s.Do(t.Context(), "me", Request{Action: "scan-options"}); err == nil {
		t.Fatal("expected progress read to fail")
	}
}

func TestScanRevokedAfterListingOnlyOfflineItems(t *testing.T) {
	s, _ := fixture(t)
	f := s.offer(t.Context(), "me", "documents")
	id := scanPrefix + "offline"
	if _, err := s.db.Exec(`INSERT INTO away_coverage VALUES(?,?,?,?,?)`, "me", f.Proof, id, "", 3); err != nil {
		t.Fatal(err)
	}
	if err := s.skip(t.Context(), "me", session{ID: id}, f.Selection); err != nil {
		t.Fatal(err)
	}
	if err := coverage(t.Context(), s.db, "me", id, &f); err != nil || f.Progress == nil || f.Progress.Unavailable != 3 || f.Problem != revoked {
		t.Fatal(f, err)
	}
}

func TestScanControlsAreExclusiveAndBoundToTheRun(t *testing.T) {
	s, scope := fixture(t)
	options := scanDo(t, s, Request{Action: "scan-options"})
	sel := options.Folders[0].Selection
	sel.Contents = true
	start := Request{Action: "scan", Revision: options.Revision, Selected: []Selection{sel}}
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for range 2 {
		wg.Go(func() { _, err := s.Do(t.Context(), "me", start); results <- err })
	}
	wg.Wait()
	if a, b := <-results, <-results; (a == nil) == (b == nil) || !errors.Is(errors.Join(a, b), ErrChanged) {
		t.Fatal(a, b)
	}
	v := scanDo(t, s, Request{Action: "scan-options"})
	rejectScan(t, s, Request{Action: "scan-stop", Review: "other", Revision: v.Revision})
	rejectScan(t, s, Request{Action: "pause", Revision: v.Revision})
	paused := scanDo(t, s, Request{Action: "scan-pause", Review: v.Review, Revision: v.Revision})
	if paused.State != "paused" || paused.Folders[0].Selection != sel {
		t.Fatal(paused)
	}
	for _, action := range []string{"scan", "activate"} {
		rejectScan(t, s, Request{Action: action, Revision: paused.Revision, Selected: start.Selected})
	}
	rejectScan(t, s, Request{Action: "dismiss", Revision: paused.Revision})
	rejectScan(t, s, Request{Action: "resume", Revision: paused.Revision})
	rejectScan(t, s, Request{Action: "scan-resume", Review: v.Review, Revision: v.Revision})
	rejectScan(t, s, Request{Action: "scan-resume", Review: v.Review, Revision: paused.Revision, Selected: start.Selected})
	s.Close()
	next := New(s.db, s.resolve, s.host)
	defer next.Close()
	next.resources = func(context.Context, bool) sample { return sample{block: memoryPressure} }
	next.idle = s.idle
	paused = scanDo(t, next, Request{Action: "scan-options"})
	scope.Instance = "changed"
	resumed := scanDo(t, next, Request{Action: "scan-resume", Revision: paused.Revision, Review: v.Review})
	if !resumed.Scan || resumed.Review != v.Review || resumed.Folders[0].Problem != revoked || !scanDo(t, next, Request{Action: "summary"}).KeepRunning {
		t.Fatal(resumed)
	}
	stopped := scanDo(t, next, Request{Action: "scan-stop", Revision: resumed.Revision, Review: v.Review})
	rejectScan(t, next, Request{Action: "scan-resume", Revision: stopped.Revision, Review: v.Review})
	var outcome string
	if err := s.db.QueryRow(`SELECT outcome FROM away_history WHERE run=?`, v.Review).Scan(&outcome); err != nil || outcome != "interrupted" || next.worker != nil {
		t.Fatal(outcome, err)
	}
}

func TestScanDoesNotTakeOverPausedAwayEvenWithInputAllowed(t *testing.T) {
	s, _ := fixture(t)
	v := scanDo(t, s, Request{Action: "scan-options"})
	choices := []Selection{v.Folders[0].Selection}
	away := scanDo(t, s, Request{Action: "activate", Revision: v.Revision, Selected: choices, KeepRunning: true})
	paused := scanDo(t, s, Request{Action: "pause", Revision: away.Revision})
	blocked := scanDo(t, s, Request{Action: "scan-options"})
	if blocked.Scan || blocked.State != "paused" || len(blocked.Folders) != 0 {
		t.Fatal(blocked)
	}
	rejectScan(t, s, Request{Action: "scan", Revision: paused.Revision, Selected: choices})
	rejectScan(t, s, Request{Action: "scan-stop", Revision: paused.Revision, Review: blocked.Review})
	if status := scanDo(t, s, Request{Action: "summary"}); status.State != "paused" || !status.KeepRunning || status.Scan {
		t.Fatal(status)
	}
}

func TestScanStopAfterCompletionKeepsSingleCompletedVisit(t *testing.T) {
	s, _ := fixture(t)
	run := session{ID: scanPrefix + "done", State: "complete"}
	if err := s.save(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	scanDo(t, s, Request{Action: "scan-stop", Review: run.ID, Revision: s.revision})
	var count int
	if err := s.db.QueryRow(`SELECT count(*) FROM away_history WHERE outcome='complete' AND run=?`, run.ID).Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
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
