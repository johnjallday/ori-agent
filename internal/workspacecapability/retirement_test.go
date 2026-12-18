package workspacecapability

import (
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestManagementOnlyFiling(t *testing.T) {
	const id = workspace.CapabilityFileJanitor
	ws := fromDownloadsTemplate("ws-1", "Inbox")
	store := newMigrationStore(ws)
	r := mustBuiltinRegistry(t)
	svc := NewService(r, store)
	check := func(installed bool) {
		t.Helper()
		items, err := svc.Catalog(ws.ID)
		if err != nil {
			t.Fatal(err)
		}
		seen := 0
		for _, item := range items {
			if item.Definition.ID == id {
				seen++
				if !item.Installed || !item.Definition.ManagementOnly || item.Definition.Companion != nil {
					t.Fatal("install or companion offered")
				}
			}
		}
		if (seen == 1) != installed || seen > 1 {
			t.Fatalf("management cards: %d, installed: %v", seen, installed)
		}
		if _, err := svc.Install(InstallRequest{WorkspaceID: ws.ID, CapabilityID: " FILE-JANITOR "}); err == nil {
			t.Fatal("accepted install")
		}
		if err := svc.InstallFilingStation(ws.ID, "manager", time.Now(), func(*workspace.Workspace) error { t.Fatal("station reached write"); return nil }); err == nil {
			t.Fatal("accepted station")
		}
		if _, err := svc.AddCompanion(ws.ID, id); err == nil {
			t.Fatal("accepted companion")
		}
		if _, err := svc.AssociateCompanion(ws.ID, id, "manager"); err == nil {
			t.Fatal("accepted association")
		}
	}
	check(false)
	m := NewMigrator(r, store, alwaysConfigured{})
	m.Run()
	check(true)
	if _, err := svc.Remove(ws.ID, id, RemoveOptions{}); err != nil {
		t.Fatal(err)
	}
	m.Run()
	check(false)
}
