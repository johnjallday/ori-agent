package folderagent

import (
	"slices"
	"sync/atomic"
	"testing"
)

// PRD 28, 29: the welcome reads the looks the hire started for this lead:
// looking while one is under way, finished after. Another lead's, a door's
// and another owner's are not the hire's.
func TestHireLooks_TheHiresLooksForThisLead(t *testing.T) {
	l, host := newHireHarness(t)
	gated := gatedSetups{fakeSetups: l.setups, entered: make(chan string, 4), gate: make(chan struct{})}
	l.svc.deps.Setups = gated
	l.svc.deps.Tickets = &numberedTickets{fakeTickets: l.tickets}
	host.add("night", oneSong(t, "Night Drive"))
	host.add("stems", oneSong(t, "Stems"))
	if n := l.svc.StartHired(t.Context(), "me", "studio"); n != 2 {
		t.Fatalf("started %d", n)
	}
	<-gated.entered
	folders, looking := l.svc.HireLooks("me", "studio", "Studio Manager")
	if !slices.Equal(folders, []string{"Night Drive", "Stems"}) || !looking {
		t.Fatalf("while looking: %v %v", folders, looking)
	}
	close(gated.gate)
	l.svc.Wait()
	folders, looking = l.svc.HireLooks("me", "studio", "Studio Manager")
	if len(folders) != 2 || looking {
		t.Fatalf("after: %v %v", folders, looking)
	}
	for _, ask := range [][2]string{{"me", "Old Manager"}, {"someone", "Studio Manager"}} {
		if got, _ := l.svc.HireLooks(ask[0], "studio", ask[1]); len(got) != 0 {
			t.Fatalf("%v sees %v", ask, got)
		}
	}
	// A door's look is not the hire's.
	host.add("door", oneSong(t, "Door"))
	l.link(t, "door", host.links["door"])
	if got, _ := l.svc.HireLooks("me", "studio", "Studio Manager"); len(got) != 2 {
		t.Fatalf("a door's look counted: %v", got)
	}
}

// The hire's hold spans only the request: the welcome is held while it lasts,
// released (and the worker woken) when it ends, and a linked look never holds
// it afterwards (PRD 31; task list group 3 boundary).
func TestBeginHire_HoldsTheWelcomeOnlyForTheRequest(t *testing.T) {
	l, host := newHireHarness(t)
	woken := atomic.Int64{}
	l.svc.deps.Store.OnWelcomeRelease(func(string) { woken.Add(1) })
	host.add("night", oneSong(t, "Night Drive"))
	end := l.svc.BeginHire("studio")
	if hold := l.svc.FolderWelcome("studio"); hold != WelcomeHeld {
		t.Fatalf("during the hire = %v", hold)
	}
	if hold := l.svc.FolderWelcome("other"); hold != WelcomeNotFed {
		t.Fatalf("another workspace = %v", hold)
	}
	l.svc.StartHired(t.Context(), "me", "studio")
	end()
	end() // once only
	if hold := l.svc.FolderWelcome("studio"); hold != WelcomeNotFed {
		t.Fatalf("after the hire = %v", hold)
	}
	if woken.Load() != 1 {
		t.Fatalf("welcome worker woken %d times", woken.Load())
	}
	l.svc.Wait()
	if hold := l.svc.FolderWelcome("studio"); hold != WelcomeNotFed {
		t.Fatalf("a finished linked look holds the welcome: %v", hold)
	}
}
