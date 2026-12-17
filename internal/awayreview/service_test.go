package awayreview

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/filesearch"
)

func fixture(t *testing.T) (*Service, *Scope) {
	t.Helper()
	db, err := database.Open(t.Context(), &database.Config{InMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	scope := &Scope{Workspace: "ws", Reference: "link", Manager: "River", Instance: "seat", Root: filesearch.AwayRoot{Witness: "apfs"}}
	s := New(db.DB, func(_ context.Context, _, key string) (Scope, error) {
		if key != "documents" {
			return Scope{}, filesearch.ErrLink
		}
		return *scope, nil
	}, Host{})
	s.idle = func() time.Duration { return time.Hour }
	s.resources = func(context.Context) sample { return sample{} }
	t.Cleanup(s.Close)
	return s, scope
}

func TestAwayDismissAfterInterruptedInventory(t *testing.T) {
	s, _ := fixture(t)
	if err := s.save(t.Context(), "me", session{ID: "run", State: "waiting"}); err != nil {
		t.Fatal(err)
	}
	if err := s.stage(t.Context(), "me", "documents", []filesearch.AwayFile{{Path: "draft.txt"}}); err != nil {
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
