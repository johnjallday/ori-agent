package folderagent

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderlook"
)

// stepSetups holds each look in its readiness read until the test lets one go,
// and counts how many are inside at once.
type stepSetups struct {
	*fakeSetups
	inside, most atomic.Int64
	entered      chan struct{}
	step         chan struct{}
}

func (s *stepSetups) Readiness(ctx context.Context, user string) folderlook.Readiness {
	now := s.inside.Add(1)
	for most := s.most.Load(); now > most && !s.most.CompareAndSwap(most, now); most = s.most.Load() {
	}
	s.entered <- struct{}{}
	<-s.step
	s.inside.Add(-1)
	return s.fakeSetups.Readiness(ctx, user)
}

func newTeamHarness(t *testing.T, workspaces ...string) (*linkedHarness, *stepSetups) {
	t.Helper()
	l := newLinkedHarness(t)
	steps := &stepSetups{fakeSetups: l.setups, entered: make(chan struct{}, 16), step: make(chan struct{}, 16)}
	l.svc.deps.Setups = steps
	l.svc.deps.Tickets = &numberedTickets{fakeTickets: l.tickets}
	l.svc.deps.LinkedLead = func(owner, id string) (string, string, bool) { return "Studio Manager", id, owner == "me" }
	for _, id := range workspaces {
		l.ws.anchors[id] = oneSong(t, "Folder "+id)
	}
	return l, steps
}

func (l *linkedHarness) startAnchor(t *testing.T, id string) {
	t.Helper()
	if err := l.svc.StartCreatedAnchor(t.Context(), "me", id, "Studio Manager"); err != nil {
		t.Fatalf("start %s: %v", id, err)
	}
}

func soon(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for range 1000 {
		if ok() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("never: " + what)
}

func (l *linkedHarness) waits(t *testing.T, id string) bool {
	t.Helper()
	v, err := l.svc.View(t.Context(), "me", id)
	if err != nil {
		t.Fatal(err)
	}
	if v.Waiting != (v.Receipt == WaitingLine) || (v.Waiting && (v.State != StateLooking || v.ProgressLine != "")) {
		t.Fatalf("%s waits in half its words: %+v", id, v)
	}
	return v.Waiting
}

func TestTeamLine_EveryOtherLookWaitsAndRunsWhenItEnds(t *testing.T) {
	l, steps := newTeamHarness(t, "before", "one", "two", "outside", "after")
	l.startAnchor(t, "before")
	<-steps.entered
	key := func(id string) RecordKey { return RecordKey{WorkspaceID: id} }
	var order []string
	refused := errors.New("changed")
	if !l.svc.RunTeamLine(func(turn TeamTurn) {
		for _, id := range []string{"one", "gone", "two"} {
			err := turn(key(id), func() error {
				order = append(order, id)
				if id == "gone" {
					return refused
				}
				return l.svc.StartCreatedAnchor(context.Background(), "me", id, "Studio Manager")
			})
			if (id == "gone") != errors.Is(err, refused) || (err == nil && l.svc.RunningAt(key(id)) && l.svc.gate.underway[key(id)]) {
				t.Errorf("%s: %v", id, err)
			}
		}
	}) {
		t.Fatal("no line")
	}
	if l.svc.RunTeamLine(func(TeamTurn) { t.Error("a second line ran") }) || !l.svc.TeamLineRunning() || !l.svc.AnyRunning() {
		t.Fatal("two lines at once")
	}
	// The look already under way is waited for, and nothing is recorded for the
	// line's places until their turn.
	l.startAnchor(t, "outside")
	soon(t, "outside waits", func() bool { return l.waits(t, "outside") })
	if l.waits(t, "before") {
		t.Fatal("the running look reads as waiting")
	}
	if _, err := l.svc.Record("me", "one"); !errors.Is(err, ErrNoRecord) {
		t.Fatalf("a place was recorded before its turn: %v", err)
	}
	for _, id := range []string{"one", "two"} {
		steps.step <- struct{}{}
		<-steps.entered
		if l.waits(t, id) || !l.waits(t, "outside") {
			t.Fatalf("not %s's turn", id)
		}
	}
	l.startAnchor(t, "after")
	if steps.most.Load() != 1 || !l.waits(t, "after") {
		t.Fatalf("%d looks at once", steps.most.Load())
	}
	// The line ends with its last look: what waited runs, side by side as ever.
	steps.step <- struct{}{}
	<-steps.entered
	<-steps.entered
	if l.waits(t, "outside") || l.waits(t, "after") || l.svc.TeamLineRunning() || steps.inside.Load() != 2 {
		t.Fatal("the waiting looks did not run together")
	}
	steps.step <- struct{}{}
	steps.step <- struct{}{}
	l.svc.Wait()
	for _, id := range []string{"before", "one", "two", "outside", "after"} {
		if rec, err := l.svc.Record("me", id); err != nil || rec.State != StateReported {
			t.Fatalf("%s: %+v %v", id, rec, err)
		}
	}
	if len(order) != 3 || len(l.svc.gate.open)+len(l.svc.gate.held)+len(l.svc.gate.underway) != 0 {
		t.Fatalf("left behind: %v %+v", order, l.svc.gate)
	}
}

// A workspace's linked looks keep their own order behind the line, and a folder
// unlinked while the line holds it stops waiting.
func TestTeamLine_LinkedLooksKeepTheirOrderAndCanBeUnlinked(t *testing.T) {
	l, steps := newTeamHarness(t, "one")
	hold := make(chan struct{})
	l.svc.RunTeamLine(func(turn TeamTurn) { <-hold })
	link := func(id string) RecordKey {
		l.host.set(func() { l.host.links[id] = oneSong(t, id) })
		if ok, err := l.svc.StartLinked(t.Context(), "me", "studio", id); err != nil || !ok {
			t.Fatalf("link %s: %v %v", id, ok, err)
		}
		return RecordKey{WorkspaceID: "studio", Link: id}
	}
	a, b, c := link("a"), link("b"), link("c")
	for _, key := range []RecordKey{a, b, c} {
		if !l.svc.WaitingTurn(key) {
			t.Fatalf("%s does not wait", key.Link)
		}
	}
	l.host.set(func() { delete(l.host.links, "a") })
	l.svc.Unlinked("studio", "a")
	if l.svc.WaitingTurn(a) || !l.svc.WaitingTurn(b) || !l.svc.WaitingTurn(c) {
		t.Fatal("unlinking moved the wrong look")
	}
	close(hold)
	<-steps.entered
	if l.svc.WaitingTurn(b) || !l.svc.WaitingTurn(c) {
		t.Fatal("b does not go first")
	}
	steps.step <- struct{}{}
	<-steps.entered
	steps.step <- struct{}{}
	l.svc.Wait()
	if steps.most.Load() != 1 {
		t.Fatalf("%d linked looks at once", steps.most.Load())
	}
	if _, err := l.svc.deps.Store.ReadAt(a); !errors.Is(err, ErrNoRecord) {
		t.Fatalf("a = %v", err)
	}
}
