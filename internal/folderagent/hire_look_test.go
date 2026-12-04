package folderagent

import (
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// hireHost lists the studio's links in link order, as the server does, and
// records the order the looks' walks ask for their folders.
type hireHost struct {
	*linkedHost
	mu    sync.Mutex
	order []string
	asked []string
}

func (h *hireHost) Links(owner, id string) []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	if owner != "me" || id != "studio" {
		return nil
	}
	return slices.Clone(h.order)
}

func (h *hireHost) Folder(owner, id, link string) (string, string, bool) {
	h.mu.Lock()
	h.asked = append(h.asked, link)
	h.mu.Unlock()
	return h.linkedHost.Folder(owner, id, link)
}

func (h *hireHost) add(link, root string) {
	h.linkedHost.set(func() { h.linkedHost.links[link] = root })
	h.mu.Lock()
	h.order = append(h.order, link)
	h.mu.Unlock()
}

func newHireHarness(t *testing.T) (*linkedHarness, *hireHost) {
	t.Helper()
	l := newLinkedHarness(t)
	host := &hireHost{linkedHost: l.host}
	l.svc.deps.LinkedLinks = host.Links
	l.svc.deps.LinkedFolder = host.Folder
	return l, host
}

func names(folders []UnlookedFolder) []string {
	out := make([]string, 0, len(folders))
	for _, f := range folders {
		out = append(out, f.ID+"="+f.Name)
	}
	return out
}

// PRD 3, 13: the folders a hire would look at are the linked ones with no
// record, found on disk, in link order. A record of any kind, whoever made it,
// keeps its folder out.
func TestUnlooked_LinkOrderWithoutARecordAndFoundOnDisk(t *testing.T) {
	l, host := newHireHarness(t)
	gone := oneSong(t, "Gone")
	host.add("night", oneSong(t, "Night Drive"))
	host.add("gone", gone)
	host.add("albums", oneSong(t, "Albums"))
	if err := os.RemoveAll(gone); err != nil {
		t.Fatal(err)
	}
	if got := names(l.svc.Unlooked("me", "studio")); !slices.Equal(got, []string{"night=Night Drive", "albums=Albums"}) {
		t.Fatalf("unlooked = %v", got)
	}
	// Albums got a look from a door; a manager who left made one for Night
	// Drive. Both keep their records and drop out.
	l.link(t, "albums", host.links["albums"])
	if err := l.svc.deps.Store.Create(&Record{WorkspaceID: "studio", Link: "night", OwnerUserID: "me", AgentName: "Old Manager", State: StateKept}); err != nil {
		t.Fatal(err)
	}
	if got := l.svc.Unlooked("me", "studio"); len(got) != 0 {
		t.Fatalf("unlooked after records = %v", names(got))
	}
	if got := l.svc.Unlooked("someone", "studio"); len(got) != 0 {
		t.Fatalf("another owner sees %v", names(got))
	}
}

// PRD 6, 13, 15: a hire starts the look at every unlooked folder, in link
// order, one at a time; a folder with a record is left exactly as it was, and
// each started look says the hire started it.
func TestStartHired_LooksAtEachUnlookedFolderInLinkOrderOneAtATime(t *testing.T) {
	l, host := newHireHarness(t)
	gated := gatedSetups{fakeSetups: l.setups, entered: make(chan string, 4), gate: make(chan struct{})}
	l.svc.deps.Setups = gated
	l.svc.deps.Tickets = &numberedTickets{fakeTickets: l.tickets}
	host.add("kept", oneSong(t, "Kept"))
	host.add("first", oneSong(t, "First"))
	host.add("second", oneSong(t, "Second"))
	host.add("third", oneSong(t, "Third"))
	kept := RecordKey{WorkspaceID: "studio", Link: "kept"}
	if err := l.svc.deps.Store.Create(&Record{WorkspaceID: "studio", Link: "kept", OwnerUserID: "me", AgentName: "Old Manager", State: StateKept}); err != nil {
		t.Fatal(err)
	}
	before, _ := l.svc.deps.Store.ReadAt(kept)

	if n := l.svc.StartHired(t.Context(), "me", "studio"); n != 3 {
		t.Fatalf("started %d looks", n)
	}
	// The three records exist at once; the first looks, the others wait.
	for _, link := range []string{"second", "third"} {
		if !l.svc.WaitingTurn(RecordKey{WorkspaceID: "studio", Link: link}) {
			t.Fatalf("%s is not waiting its turn", link)
		}
	}
	if l.svc.WaitingTurn(RecordKey{WorkspaceID: "studio", Link: "first"}) {
		t.Fatal("the first folder waits")
	}
	host.mu.Lock()
	host.asked = nil
	host.mu.Unlock()
	<-gated.entered
	close(gated.gate)
	l.svc.Wait()

	host.mu.Lock()
	var walked []string
	for _, link := range host.asked {
		if !slices.Contains(walked, link) {
			walked = append(walked, link)
		}
	}
	host.mu.Unlock()
	if !slices.Equal(walked, []string{"first", "second", "third"}) && !slices.Equal(walked, []string{"second", "third"}) {
		t.Fatalf("looked at in the order %v", walked)
	}
	if got := l.tickets.opened; !slices.Equal(got, []string{"Look around First · Studio Manager", "Look around Second · Studio Manager", "Look around Third · Studio Manager"}) {
		t.Fatalf("tickets = %v", got)
	}
	for _, link := range []string{"first", "second", "third"} {
		rec, err := l.svc.deps.Store.ReadAt(RecordKey{WorkspaceID: "studio", Link: link})
		if err != nil || rec.StartedBy != StartedByHire || rec.State != StateReported || rec.AgentName != "Studio Manager" {
			t.Fatalf("%s = %+v %v", link, rec, err)
		}
	}
	after, _ := l.svc.deps.Store.ReadAt(kept)
	if after.State != before.State || after.AgentName != before.AgentName || after.UpdatedAt != before.UpdatedAt {
		t.Fatalf("the kept folder's record changed: %+v", after)
	}
	l.noWorkspaceWideEffects(t)

	// Hired again (a second tab, a repeated request): nothing more starts.
	if n := l.svc.StartHired(t.Context(), "me", "studio"); n != 0 {
		t.Fatalf("a second hire started %d looks", n)
	}
	if len(l.tickets.opened) != 3 {
		t.Fatalf("tickets = %v", l.tickets.opened)
	}
}

// PRD 10, 16: without a lead nothing starts; a folder whose look cannot start
// (it vanished between the list and the start) is skipped and the rest start.
func TestStartHired_NothingWithoutALeadAndAFailedFolderSkipped(t *testing.T) {
	l, host := newHireHarness(t)
	host.add("night", oneSong(t, "Night Drive"))
	l.host.set(func() { l.host.lead = "" })
	if n := l.svc.StartHired(t.Context(), "me", "studio"); n != 0 {
		t.Fatalf("no lead started %d", n)
	}
	if len(l.tickets.opened) != 0 || len(l.svc.deps.Store.Links("studio")) != 0 {
		t.Fatal("a look began without a lead")
	}
	l.host.set(func() { l.host.lead = "Studio Manager" })
	host.add("later", oneSong(t, "Later"))
	// The night link's witness fails at the start: that folder has had no
	// look; later still gets one.
	calls := 0
	l.svc.deps.LinkedFolder = func(owner, id, link string) (string, string, bool) {
		root, witness, ok := host.Folder(owner, id, link)
		if link == "night" {
			calls++
			if calls > 1 { // listed, then gone at the start
				return root, "", ok
			}
		}
		return root, witness, ok
	}
	if n := l.svc.StartHired(t.Context(), "me", "studio"); n != 1 {
		t.Fatalf("started %d", n)
	}
	l.svc.Wait()
	if _, err := l.svc.deps.Store.ReadAt(RecordKey{WorkspaceID: "studio", Link: "night"}); err == nil {
		t.Fatal("a folder that could not start has a record")
	}
	rec, err := l.svc.deps.Store.ReadAt(RecordKey{WorkspaceID: "studio", Link: "later"})
	if err != nil || rec.StartedBy != StartedByHire {
		t.Fatalf("later = %+v %v", rec, err)
	}
}

// A door's look and Look around are not the hire's: their records say nothing
// about a hire.
func TestStartLinked_IsNotMarkedAsTheHires(t *testing.T) {
	l, host := newHireHarness(t)
	host.add("night", oneSong(t, "Night Drive"))
	key := l.link(t, "night", host.links["night"])
	rec, err := l.svc.deps.Store.ReadAt(key)
	if err != nil || rec.StartedBy != "" {
		t.Fatalf("door record = %+v %v", rec, err)
	}
	if !strings.Contains(l.tickets.opened[0], "Night Drive") {
		t.Fatalf("tickets = %v", l.tickets.opened)
	}
}

// A waiting look that is unlinked leaves the line; the one behind it still
// gets its turn after the running one (link-folder-look PRD 14 on the ordered
// line).
func TestTurnLine_AnUnlinkedWaiterLeavesTheLineInOrder(t *testing.T) {
	l, host := newHireHarness(t)
	gated := gatedSetups{fakeSetups: l.setups, entered: make(chan string, 4), gate: make(chan struct{})}
	l.svc.deps.Setups = gated
	l.svc.deps.Tickets = &numberedTickets{fakeTickets: l.tickets}
	host.add("a", oneSong(t, "A"))
	host.add("b", oneSong(t, "B"))
	host.add("c", oneSong(t, "C"))
	if n := l.svc.StartHired(t.Context(), "me", "studio"); n != 3 {
		t.Fatalf("started %d", n)
	}
	<-gated.entered
	l.host.set(func() { delete(l.host.links, "b") })
	l.svc.Unlinked("studio", "b")
	if l.svc.WaitingTurn(RecordKey{WorkspaceID: "studio", Link: "b"}) {
		t.Fatal("an unlinked folder still waits")
	}
	if !l.svc.WaitingTurn(RecordKey{WorkspaceID: "studio", Link: "c"}) {
		t.Fatal("c stopped waiting before a finished")
	}
	close(gated.gate)
	done := make(chan struct{})
	go func() { l.svc.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("the line never moved past the unlinked folder")
	}
	if rec, err := l.svc.deps.Store.ReadAt(RecordKey{WorkspaceID: "studio", Link: "c"}); err != nil || rec.State != StateReported {
		t.Fatalf("c = %+v %v", rec, err)
	}
}
