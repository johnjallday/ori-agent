package folderagent

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestEverydayDesktopOnlyUsesImmediateMetadata(t *testing.T) {
	l := newLinkedHarness(t)
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(root, "Projects"), 0750); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"Studio Recording v1.wav", "Studio Recording v2.wav", "Studio Recording notes.txt", "Projects/hidden.txt"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte("secret"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	l.ws.anchors["studio"] = root
	a := EverydayLook{Owner: "me", WorkspaceID: "studio", Agent: l.host.lead, Instance: "seat", Reference: "ref", Binding: "grant", Root: root, Identity: folderWitness(root)}
	l.svc.deps.Pins = everydayPins{l.pins}
	l.svc.deps.EverydayListing = func(owner, id string) (EverydayLook, bool) { return a, true }
	l.svc.deps.KnownFolderRoot = knownOnly("desktop", root)
	if err := l.svc.StartEverydayLook(t.Context(), a); err != nil {
		t.Fatal(err)
	}
	l.svc.Wait()
	rec, err := l.svc.Record("me", "studio")
	if err != nil || rec.DesktopLook == nil || rec.State != StateReported || rec.Map.Entries != 4 || rec.Turn != nil || rec.RuleSource != "" {
		t.Fatalf("%+v %v", rec, err)
	}
	result := l.tickets.finished[rec.TicketID]
	if !strings.Contains(result, "3 files share “Studio Recording”") || strings.Contains(result, "secret") || !strings.Contains(result, "Workbench") {
		t.Fatal(result)
	}
	if _, err := l.svc.LookFurther(t.Context(), "me", "studio", nil, ""); err == nil {
		t.Fatal("recursive look")
	}
	if err := l.svc.StartEverydayLook(t.Context(), a); err != nil {
		t.Fatal(err)
	}
	if len(l.tickets.opened) != 1 || l.memory.calls.Load() != 0 || l.pins.calls.Load() != 1 {
		t.Fatal("repeated look or implicit side effects")
	}
	a.Instance = "new"
	if l.svc.currentDesktopLook(rec) {
		t.Fatal("replaced seat")
	}
}
