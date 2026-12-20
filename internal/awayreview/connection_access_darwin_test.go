package awayreview

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func denyConnection(t *testing.T, s *Service, v View) {
	t.Helper()
	r := decisionRequest(v, "reject", "")
	r.Revision = s.revision // a fresh toolbar revision must not authorize an old card
	if _, err := s.Do(t.Context(), "me", r); !errors.Is(err, ErrChanged) {
		t.Fatal("stale connection accepted", err)
	}
}

func TestConnectionRechecksRecipientScopeAndVersion(t *testing.T) {
	s, scopes, a := connectionFixture(t)
	v := connectedReview(t, s, "one")
	v = decide(t, s, v, "confirm", "")
	docs := connectionFile(t, v, "documents")
	for _, field := range []*string{&a.ID, &a.Instance, &a.HQ, &a.Name} {
		was := *field
		*field = ""
		if got := historyView(t, s, "one"); len(got.Discovery.Connections) != 0 || len(got.Folders[0].Findings) != 1 {
			t.Fatal("unavailable recipient must not interfere with private reviews", got)
		}
		denyConnection(t, s, v)
		refused(t, s, "me", docs)
		if field != &a.Name {
			*field = "other"
			denyConnection(t, s, v)
			refused(t, s, "me", docs)
		}
		*field = was
	}
	checkPair := func() {
		t.Helper()
		cards := historyView(t, s, "one").Discovery.Connections
		if len(cards) != 1 || len(cards[0].Sources) != 2 || cards[0].Confirmed {
			t.Fatal(cards)
		}
		denyConnection(t, s, v)
		refused(t, s, "me", docs)
	}
	scopes["desktop"].Instance = "other"
	checkPair()
	scopes["desktop"].Instance = "desktop"
	path := filepath.Join(scopes["desktop"].Root.Path, "Private.txt")
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("Replacement. Project: OAK-413"), 0600); err != nil {
		t.Fatal(err)
	}
	checkPair()
	endReview(t, s)
	second := connectedReview(t, s, "two")
	if c := second.Discovery.Connections[0]; c.Confirmed || len(c.Sources) != 3 {
		t.Fatal(c)
	}
	checkPair()
}

func TestConnectionWithdrawalAndForgetPruneEveryView(t *testing.T) {
	s, _, _ := connectionFixture(t)
	first := connectedReview(t, s, "one")
	decide(t, s, first, "confirm", "")
	endReview(t, s)
	v := connectedReview(t, s, "two")
	q := connectionFile(t, v, "downloads")
	q.Source = ""
	change(t, s, q, FileEdit{Action: "correct", Field: "category", Value: "Survey"})
	denyConnection(t, s, v)
	refused(t, s, "me", q)
	for _, review := range []string{"one", "two"} {
		card := historyView(t, s, review).Discovery.Connections[0]
		for _, item := range card.Sources {
			if item.Key == "downloads" && item.Category != "Survey" {
				t.Fatal(item)
			}
		}
	}
	old := historyView(t, s, "two")
	if _, err := s.Do(t.Context(), "me", Request{Action: "withdraw", Revision: old.Revision, Withdraw: "downloads"}); err != nil {
		t.Fatal(err)
	}
	denyConnection(t, s, old)
	refused(t, s, "me", connectionFile(t, old, "documents"))
	for _, review := range []string{"", "one", "two"} {
		got := historyView(t, s, review)
		if c := got.Discovery.Connections[0]; len(c.Sources) != 2 || c.Confirmed || len(got.Discovery.Shared) != 2 {
			t.Fatal(got.Discovery)
		}
		if got.Folders[1].Progress.Total != 1 || len(got.Folders[1].Findings) != 1 {
			t.Fatal("ordinary review lost", got)
		}
	}
	pair := historyView(t, s, "one")
	q = connectionFile(t, pair, "documents")
	q.Source = ""
	change(t, s, q, FileEdit{Action: "forget"})
	refused(t, s, "me", connectionFile(t, pair, "desktop"))
	for _, review := range []string{"", "one", "two"} {
		got := historyView(t, s, review)
		if len(got.Discovery.Connections) != 0 || got.Pending != pair.Pending-1 || got.Folders[0].Progress.Total != 1 {
			t.Fatal(got)
		}
	}
	if err := s.forget(t.Context(), "me"); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := s.db.QueryRow(`SELECT (SELECT count(*) FROM away_sharing)+(SELECT count(*) FROM away_connections)`).Scan(&n); err != nil || n != 0 {
		t.Fatal(n, err)
	}
}

func TestConnectionDepthCutSurvivesInterruptedWalkAndRestoredReading(t *testing.T) {
	s, _, _ := connectionFixture(t)
	v := connectedReview(t, s, "one")
	endReview(t, s)
	sel := s.offer(t.Context(), "me", "documents").Selection
	if err := s.save(t.Context(), "me", session{ID: "shallow", State: "waiting", Selected: []Selection{sel}}); err != nil {
		t.Fatal(err)
	}
	denyConnection(t, s, v)
	endReview(t, s)
	reviewAll(t, s, "three", "")
	if d := historyView(t, s, "one").Discovery; len(d.Shared) != 2 || len(d.Connections[0].Sources) != 2 {
		t.Fatal(d)
	}
	refused(t, s, "me", connectionFile(t, v, "documents"))
}

func TestConnectionRecipientChangesDuringProjection(t *testing.T) {
	s, _, a := connectionFixture(t)
	v := connectedReview(t, s, "one")
	calls := 0
	s.host.Assistant = func(context.Context, string) Assistant {
		calls++
		if calls == 1 {
			return *a
		}
		return Assistant{}
	}
	denyConnection(t, s, v)
	if calls < 2 {
		t.Fatal("did not check again after projection")
	}
}
