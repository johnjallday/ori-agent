package folderagent

import (
	"errors"
	"os"
	"strings"
	"testing"
)

// newHandOffHarness is a workspace that links demo's songs and another folder,
// so the songs' report offers a workspace of its own (linked-folder-becomes-
// place PRD 3), from a link agents can change.
func newHandOffHarness(t *testing.T) *becomeHarness {
	t.Helper()
	b := newBecomeHarness(t)
	b.places.set(func() { b.places.check.Become = false })
	return b
}

func TestHandOff_TheCardOffersTheWriteLineAndNeverPreselectsTheLead(t *testing.T) {
	b := newHandOffHarness(t)
	view, _ := b.svc.ViewAt(t.Context(), "me", b.key)
	if view.Plan.Handoff != HandoffPlace || view.Plan.Lines[0].Name != "Creates a workspace named Ori Music Demo. You choose its manager next." {
		t.Fatalf("hand-off plan = %q %+v", view.Plan.Handoff, view.Plan.Lines)
	}
	card, err := b.svc.ChooseLinkedPlace(t.Context(), "me", b.key)
	if err != nil {
		t.Fatal(err)
	}
	if card.Write == nil || card.Write.Line != "Let its agents change files in Ori Music Demo" ||
		card.Write.Off != "After this, no agent can change files in Ori Music Demo." {
		t.Fatalf("write line = %+v", card.Write)
	}
	if card.Hire != nil && card.Hire.Existing == "Studio Manager" {
		t.Fatal("the current lead was preselected")
	}
	// A link that could only read: no line.
	b.places.set(func() { b.places.check.Writable = false })
	card, _ = b.svc.ChooseLinkedPlace(t.Context(), "me", b.key)
	if card.Write != nil {
		t.Fatalf("write line for a read-only link = %+v", card.Write)
	}
}

// Hire & build carries the first look over: no walk, no ticket, no turn; the
// report says whose look it was; the link becomes read only; the ticked line
// gives the new workspace write access and keeps its lead's Toolbox
// (PRD 23, 26–29, 43, 44).
func TestHandOff_HireAndBuildCarriesTheLookOverAndNarrowsTheLink(t *testing.T) {
	b := newHandOffHarness(t)
	opened := len(b.tickets.opened)
	card, err := b.svc.ChooseLinkedPlace(t.Context(), "me", b.key)
	if err != nil {
		t.Fatal(err)
	}
	view, err := b.svc.Start(t.Context(), "me", card.Token, "", Hire{Write: true})
	if err != nil {
		t.Fatal(err)
	}
	b.svc.Wait()
	if len(b.ws.created) != 1 || b.ws.created[0].AnchorPath != b.root || view.WorkspaceID != "ws-1" {
		t.Fatalf("created = %+v view %s", b.ws.created, view.WorkspaceID)
	}
	if len(b.tickets.opened) != opened || b.svc.Running("ws-1") || b.pins.calls.Load() != 0 {
		t.Fatalf("a second look: tickets %v running %v pins %d", b.tickets.opened, b.svc.Running("ws-1"), b.pins.calls.Load())
	}
	if len(b.places.granted) != 1 || b.places.granted[0] != "ws-1" || len(b.places.narrowed) != 1 || b.places.narrowed[0] != "studio/albums" {
		t.Fatalf("granted %v narrowed %v", b.places.granted, b.places.narrowed)
	}
	own, err := b.svc.deps.Store.Read("ws-1")
	if err != nil {
		t.Fatal(err)
	}
	if own.State != StateReported || !own.CarriedOver || !own.KeepsToolbox || own.SeededFrom == nil || own.TicketID != "" || own.Map == nil ||
		own.AgentName != "Ori Music Demo Manager" || own.WorkspaceName != "Ori Music Demo" {
		t.Fatalf("seeded record = %+v", own)
	}
	if view.LookedIn != "This is what Ori found when Studio Manager looked in Studio." || view.ModelSentence != "" ||
		view.Plan == nil || view.Plan.DefaultReason != "This is Ori's default plan. Ask Ori Music Demo Manager to look, and it makes its own." {
		t.Fatalf("seeded view: looked %q model %q reason %q", view.LookedIn, view.ModelSentence, view.Plan.DefaultReason)
	}
	if strings.Contains(view.ModelSentence+view.LookedIn, "Ori Music Demo Manager looked") {
		t.Fatal("the report says the new lead looked")
	}
	// The carried report says when that first look was: its walk's own stamp,
	// travelling with the map (look-further-with-a-job).
	if view.LookedAt.IsZero() || !view.LookedAt.Equal(own.Map.Updated) {
		t.Fatalf("carried looked at %v, want the first look's %v", view.LookedAt, own.Map.Updated)
	}
	// The first workspace's report is the receipt: the link is read only now.
	first, err := b.svc.ViewAt(t.Context(), "me", b.key)
	if err != nil {
		t.Fatal(err)
	}
	if first.State != StateSetUp || first.Setup.Receipt.Place == nil || first.Setup.Receipt.PlaceLink != PlaceLinkReadOnly ||
		first.StageLine != "Ori Music Demo has a workspace of its own." {
		t.Fatalf("receipt = %+v %+v", first.Setup.Receipt, first.StageLine)
	}
	// A place receipt says no look's time.
	if !first.LookedAt.IsZero() || first.Look != nil {
		t.Fatalf("receipt looked at %v look %+v", first.LookedAt, first.Look)
	}
	// Asking the new lead to look gives it its own look; it keeps its Toolbox.
	firstLook := own.Map.Updated
	if _, err := b.svc.LookFurther(t.Context(), "me", "ws-1", nil, ""); err != nil {
		t.Fatal(err)
	}
	b.svc.Wait()
	own, _ = b.svc.deps.Store.Read("ws-1")
	if own.CarriedOver || own.State != StateReported || b.pins.calls.Load() != 0 {
		t.Fatalf("after the look: carried %v state %s pins %d", own.CarriedOver, own.State, b.pins.calls.Load())
	}
	// The new look's walk stamped the map again, so the line moves with it.
	again, _ := b.svc.View(t.Context(), "me", "ws-1")
	if !again.LookedAt.Equal(own.Map.Updated) || again.LookedAt.Before(firstLook) {
		t.Fatalf("after the look: looked at %v (first %v)", again.LookedAt, firstLook)
	}
}

func TestHandOff_UntickedOrFromAReadOnlyLinkIsAnOrdinaryFedWorkspace(t *testing.T) {
	for name, set := range map[string]func(b *becomeHarness) Hire{
		"unticked":         func(*becomeHarness) Hire { return Hire{} },
		"a read-only link": func(b *becomeHarness) Hire { b.places.check.Writable = false; return Hire{Write: true} },
	} {
		t.Run(name, func(t *testing.T) {
			b := newHandOffHarness(t)
			var hire Hire
			b.places.set(func() { hire = set(b) })
			card, err := b.svc.ChooseLinkedPlace(t.Context(), "me", b.key)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := b.svc.Start(t.Context(), "me", card.Token, "", hire); err != nil {
				t.Fatal(err)
			}
			b.svc.Wait()
			if len(b.places.granted) != 0 {
				t.Fatalf("granted %v", b.places.granted)
			}
			if own, _ := b.svc.deps.Store.Read("ws-1"); own.KeepsToolbox || !own.CarriedOver {
				t.Fatalf("own = %+v", own)
			}
			// The first link becomes read only either way (PRD 23).
			if len(b.places.narrowed) != 1 {
				t.Fatalf("narrowed %v", b.places.narrowed)
			}
		})
	}
}

// A link that could not be made read only: the workspace stays, and the
// receipt says the link is still writable (PRD 25).
func TestHandOff_ALinkThatStaysWritableIsSaid(t *testing.T) {
	b := newHandOffHarness(t)
	b.places.set(func() { b.places.narrowFails = true; b.places.grantErr = errors.New("no connection") })
	card, _ := b.svc.ChooseLinkedPlace(t.Context(), "me", b.key)
	view, err := b.svc.Start(t.Context(), "me", card.Token, "", Hire{Write: true})
	if err != nil {
		t.Fatal(err)
	}
	b.svc.Wait()
	first, _ := b.svc.ViewAt(t.Context(), "me", b.key)
	if first.Setup.Receipt.PlaceLink != PlaceLinkWritable || view.WorkspaceID != "ws-1" {
		t.Fatalf("receipt link = %q", first.Setup.Receipt.PlaceLink)
	}
	// A grant that failed leaves an ordinary fed workspace, not a half one.
	if own, _ := b.svc.deps.Store.Read("ws-1"); own.KeepsToolbox {
		t.Fatal("a failed grant kept the Toolbox")
	}
}

// The folder changed since the look: the new workspace looks as it does
// today, with its own ticket and walk (PRD 27).
func TestHandOff_AFolderChangedSinceTheLookIsLookedAtAgain(t *testing.T) {
	b := newHandOffHarness(t)
	card, err := b.svc.ChooseLinkedPlace(t.Context(), "me", b.key)
	if err != nil {
		t.Fatal(err)
	}
	opened := len(b.tickets.opened)
	if err := os.Rename(b.root, b.root+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(b.root, 0o750); err != nil {
		t.Fatal(err)
	}
	if _, err := b.svc.Start(t.Context(), "me", card.Token, "", Hire{}); err != nil {
		t.Fatal(err)
	}
	b.svc.Wait()
	own, _ := b.svc.deps.Store.Read("ws-1")
	if own.SeededFrom != nil || own.CarriedOver || len(b.tickets.opened) != opened+1 || own.TicketID == "" {
		t.Fatalf("own = %+v tickets %v", own, b.tickets.opened)
	}
}
