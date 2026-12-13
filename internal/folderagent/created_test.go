package folderagent

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
)

func TestEverydayCancelledLookDoesNotLeaveARecordOrTicket(t *testing.T) {
	l := newLinkedHarness(t)
	root := oneSong(t, "Downloads")
	l.ws.anchors["studio"] = root
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	look := EverydayLook{Owner: "me", WorkspaceID: "studio", Agent: "Studio Manager", Root: root, Identity: folderWitness(root)}
	if err := l.svc.StartEverydayLook(ctx, look); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled look: %v", err)
	}
	if _, err := l.svc.Record("me", "studio"); !errors.Is(err, ErrNoRecord) || len(l.tickets.opened) != 0 {
		t.Fatalf("record error = %v, tickets = %v", err, l.tickets.opened)
	}
}

// PRD 5: a workspace created on an existing folder through the reviewed create
// starts its lead's first look on its own, proven by the folder's identity at
// creation and rechecked before every walk.
func TestStartCreatedAnchor_LooksOnceAndRechecksTheFolder(t *testing.T) {
	l := newLinkedHarness(t)
	root := oneSong(t, "Existing")
	l.ws.anchors["studio"] = root
	if err := l.svc.StartCreatedAnchor(t.Context(), "me", "studio", "Someone Else"); !errors.Is(err, ErrNotOwner) {
		t.Fatalf("another agent started the look: %v", err)
	}
	if err := l.svc.StartCreatedAnchor(t.Context(), "me", "studio", "Studio Manager"); err != nil {
		t.Fatal(err)
	}
	l.svc.Wait()
	rec, err := l.svc.RecordAt("me", RecordKey{WorkspaceID: "studio"})
	if err != nil {
		t.Fatal(err)
	}
	if rec.AssignedLink != CreatedAnchorLink || rec.LinkWitness == "" || rec.State != StateReported || rec.Linked() ||
		rec.FolderName != "Existing" || !strings.HasPrefix(l.tickets.opened[0], "Look around Existing") {
		t.Fatalf("record = %+v tickets %v", rec, l.tickets.opened)
	}
	// One look only: a second start finds the record and starts nothing.
	_ = l.svc.StartCreatedAnchor(t.Context(), "me", "studio", "Studio Manager")
	l.svc.Wait()
	if len(l.tickets.opened) != 1 {
		t.Fatalf("a second first look started: %v", l.tickets.opened)
	}
	// A browser naming the created anchor gets nothing: Look around's own
	// proof is the host's, and it does not know this one.
	if err := l.svc.StartAssigned(t.Context(), "me", "other", "Studio Manager", CreatedAnchorLink, ""); err == nil {
		t.Fatal("the created-anchor proof was accepted from a request")
	}
	// The folder replaced at the anchor: the report is no longer authority.
	if err := os.Rename(root, root+" (old)"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(root, 0o750); err != nil {
		t.Fatal(err)
	}
	if _, err := l.svc.RecordAt("me", RecordKey{WorkspaceID: "studio"}); !errors.Is(err, ErrWrongState) {
		t.Fatalf("a replaced folder kept its report's authority: %v", err)
	}
	if _, err := l.svc.LookFurther(t.Context(), "me", "studio", nil, ""); err == nil {
		t.Fatal("a replaced folder could be looked at again")
	}
}
