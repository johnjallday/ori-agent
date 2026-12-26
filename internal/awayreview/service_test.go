package awayreview

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/testutil/testdb"
)

// Seed an arbitrary review without a live worker.
func (s *Service) save(ctx context.Context, owner string, run session) error {
	previous, err := s.load(ctx, owner)
	if err != nil {
		return err
	}
	run.persisted = previous.persisted
	return s.transition(ctx, owner, &run)
}

// fixture gives each test its own copy of the migrated database. No test here
// is about opening one, and running the migrations again for every test was
// nine tenths of this package's time under the race detector.
func fixture(t *testing.T) (*Service, *Scope) {
	t.Helper()
	db := testdb.OpenWithCleanup(t)
	scope := &Scope{Workspace: "ws", Reference: "link", Manager: "River", Instance: "seat", Root: filesearch.AwayRoot{Witness: "apfs"}}
	s := New(db.DB, func(_ context.Context, _, key string) (Scope, error) {
		if key != "documents" {
			return Scope{}, filesearch.ErrLink
		}
		return *scope, nil
	}, Host{})
	s.idle = func() time.Duration { return time.Hour }
	s.resources = func(context.Context, bool) sample { return sample{} }
	t.Cleanup(s.Close)
	return s, scope
}

func TestAwayDismissAfterInterruptedInventory(t *testing.T) {
	s, _ := fixture(t)
	if err := s.save(t.Context(), "me", session{ID: "run", State: "waiting"}); err != nil {
		t.Fatal(err)
	}
	if err := s.stage(t.Context(), "me", "documents", session{}, []filesearch.AwayFile{{Path: "draft.txt"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Do(t.Context(), "me", Request{Action: "dismiss", Revision: s.revision}); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := s.db.QueryRow(`SELECT count(*) FROM away_inventory`).Scan(&left); err != nil || left != 0 {
		t.Fatal(left, err)
	}
}

func TestAwaySwitchRequiresConfirmationAndPreservesScope(t *testing.T) {
	s, _ := fixture(t)
	do := func(r Request) View {
		t.Helper()
		v, err := s.Do(t.Context(), "me", r)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	refuse := func(r Request) {
		t.Helper()
		if _, err := s.Do(t.Context(), "me", r); !errors.Is(err, ErrChanged) {
			t.Fatalf("expected changed, got %v", err)
		}
	}
	view := do(Request{Action: "view"})
	for _, action := range []string{"pause", "resume", "activate"} {
		refuse(Request{Action: action, Revision: view.Revision})
	}
	refuse(Request{Action: "summary", KeepRunning: true})
	sel := view.Folders[0].Selection
	sel.Contents = true
	active := do(Request{Action: "activate", Revision: view.Revision, Selected: []Selection{sel}, KeepRunning: true})
	status := do(Request{Action: "summary"})
	if status.Revision != active.Revision || !status.KeepRunning || status.State != "waiting" || len(status.Folders) != 0 {
		t.Fatal(status)
	}
	refuse(Request{Action: "pause", Revision: view.Revision})
	paused := do(Request{Action: "pause", Revision: status.Revision})
	if paused.State != "paused" || paused.Folders[0].Selection != sel || !paused.KeepRunning {
		t.Fatal(paused)
	}
	refuse(Request{Action: "resume", Revision: status.Revision, KeepRunning: true})
	refuse(Request{Action: "resume", Revision: paused.Revision, KeepRunning: true, Selected: []Selection{sel}})
	normal := do(Request{Action: "resume", Revision: paused.Revision})
	if normal.KeepRunning || normal.State != "waiting" || normal.Folders[0].Selection != sel {
		t.Fatal(normal)
	}
	paused = do(Request{Action: "pause", Revision: normal.Revision})
	manual := do(Request{Action: "resume", Revision: paused.Revision, KeepRunning: true})
	if !manual.KeepRunning || manual.Folders[0].Selection != sel {
		t.Fatal(manual)
	}
	s.Close()
	next := New(s.db, s.resolve, s.host)
	defer next.Close()
	v, err := next.Do(t.Context(), "me", Request{Action: "summary"})
	if err != nil || next.worker != nil || v.State != "paused" || !v.KeepRunning {
		t.Fatal(v, err)
	}
}

func TestOneExactConfirmation(t *testing.T) {
	s, scope := fixture(t)
	do := func(r Request) (View, error) { return s.Do(t.Context(), "me", r) }
	v, err := do(Request{Action: "view"})
	if err != nil || v.State != "" || len(v.Folders) != 3 || v.Folders[0].Contents || v.Folders[1].Proof != "" || v.Folders[0].Manager != "River" {
		t.Fatal(v, err)
	}
	f := v.Folders[0].Selection
	r := Request{Action: "activate", Revision: v.Revision, Selected: []Selection{f}}
	for _, sel := range [][]Selection{nil, {f, f}, {v.Folders[1].Selection}, {{Key: "other", Proof: f.Proof}}} {
		bad := r
		bad.Selected = sel
		if _, e := do(bad); !errors.Is(e, ErrChanged) {
			t.Fatal(e)
		}
	}
	if _, e := s.Do(t.Context(), "other", r); !errors.Is(e, ErrChanged) {
		t.Fatal(e)
	}
	scope.Instance = "new"
	if _, e := do(r); !errors.Is(e, ErrChanged) {
		t.Fatal(e)
	}
	scope.Instance = "seat"
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for range 2 {
		wg.Go(func() { _, e := do(r); results <- e })
	}
	wg.Wait()
	if a, b := <-results, <-results; (a == nil) == (b == nil) {
		t.Fatal(a, b)
	}
	v, err = do(Request{Action: "view"})
	if err != nil || v.State != "waiting" || len(v.Folders) != 1 || v.Folders[0].Contents {
		t.Fatal(v, err)
	}
	if _, e := do(Request{Action: "dismiss", Revision: v.Revision}); e != nil {
		t.Fatal(e)
	}
	if _, e := do(r); !errors.Is(e, ErrChanged) {
		t.Fatal(e)
	}
}
