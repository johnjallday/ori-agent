package workspace

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDesktopShortcutBindsSelectionTargetAndOwner(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	const a = "Screenshot 2026-01-01 at 12.00.00.png"
	const b = "Screenshot 2026-01-01 at 12.01.00.png"
	for _, name := range []string{a, b} {
		desktopFile(t, f.root, name, "image")
	}
	target := newTestWorkspace("studio", "Studio")
	if err := f.store.Save(target); err != nil {
		t.Fatal(err)
	}
	d, ok := f.h.deskTarget("local", f.id, target.ID, "")
	if !ok {
		t.Fatal("target missing")
	}
	v := desktopRead(t, f, 200)
	q := deskRequest(v, "link", a)
	q.Link = &d
	q.Approval = sendDesk(t, f, q, 200)["approval"].(string)
	if len(desktopRead(t, f, 200).Shortcuts) != 0 {
		t.Fatal("preview wrote a shortcut")
	}
	tampered := q
	tampered.Items = deskRequest(v, "link", b).Items
	sendDesk(t, f, tampered, 409)
	sendDesk(t, f, q, 200)
	sendDesk(t, f, q, 409)
	v = desktopRead(t, f, 200)
	if len(v.Shortcuts) != 1 || v.Shortcuts[0].Names[0] != a || len(v.Shortcuts[0].Names) != 1 || v.Shortcuts[0].Target == nil {
		t.Fatal(v.Shortcuts)
	}
	q = deskRequest(v, "link", b)
	q.Link = &d
	q.Approval = sendDesk(t, f, q, 200)["approval"].(string)
	if err := f.store.Update(target.ID, func(ws *Workspace) error {
		if len(ws.DirectoryReferences) > 0 || len(ws.Tasks) > 0 {
			t.Fatal("shortcut granted access")
		}
		ws.OwnerUserID = "other"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	sendDesk(t, f, q, 409)
	if desktopRead(t, f, 200).Shortcuts[0].Target != nil {
		t.Fatal("showed foreign destination")
	}
	desktopFile(t, f.root, "replacement", "new")
	if err := os.Rename(filepath.Join(f.root, "replacement"), filepath.Join(f.root, a)); err != nil {
		t.Fatal(err)
	}
	if link := desktopRead(t, f, 200).Shortcuts[0]; link.Missing != 1 || len(link.Names) > 0 {
		t.Fatal(link)
	}
}
