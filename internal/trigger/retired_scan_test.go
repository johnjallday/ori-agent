package trigger

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestRetiredScanNeverAdmittedOrReplayed(t *testing.T) {
	_, source := triggerAdmissionFixture(t, "ws1")
	root := t.TempDir()
	old := Trigger{ID: "old", Name: "Renamed", WorkspaceID: "ws1", Type: TypeFileWatch, Enabled: true,
		Action: Action{Kind: ActionDomainScan, Domain: "downloads_janitor"}, FileWatch: &FileWatchConfig{Path: root},
		PendingFire: &PendingFire{FireID: "queued", CreatedAt: time.Now(), Events: []Event{{Kind: "create"}}}}
	other := old
	other.ID, other.Name, other.Action.Domain, other.PendingFire = "other", "Filing", "blueprint", nil
	data, err := json.Marshal(triggersFile{Triggers: []*Trigger{&old, &other}})
	triggerAdmissionMust(t, err)
	triggerAdmissionMust(t, os.WriteFile(filepath.Join(source.folders["ws1"], TriggersFileName), data, 0600))
	for boot := 0; boot < 3; boot++ {
		source.set("ws1", boot != 1, boot != 1)
		svc, err := NewService(ServiceConfig{Source: source})
		triggerAdmissionMust(t, err)
		svc.RegisterDomainScanHandler(old.Action.Domain, domainScanFunc(func(_, _ string, _ int, _ string) error {
			t.Error("dispatched retired scan")
			return nil
		}))
		triggerAdmissionMust(t, svc.Start())
		if boot == 1 {
			if len(svc.List("ws1")) != 0 {
				t.Fatal("dormant workspace admitted")
			}
			source.set("ws1", true, true)
			triggerAdmissionMust(t, svc.ReconcileWorkspace("ws1"))
		}
		if got := svc.List("ws1"); len(got) != 1 || got[0].ID != other.ID || !svc.watch.watcher.IsWatching(runtimeTriggerKey("ws1", other.ID)) || svc.watch.watcher.IsWatching(runtimeTriggerKey("ws1", old.ID)) {
			t.Fatalf("boot %d: wrong watches %+v", boot, got)
		}
		if _, err := svc.Create(old); err == nil {
			t.Fatal("recreated scan")
		}
		if _, err := svc.Update("ws1", other.ID, func(t *Trigger) error { t.Action = old.Action; return nil }); err == nil {
			t.Fatal("retargeted watch")
		}
		if _, err := svc.SetEnabled("ws1", old.ID, true); err == nil {
			t.Fatal("re-enabled scan")
		}
		if err := svc.watch.Add(old); err == nil {
			t.Fatal("registered stale watch")
		}
		svc.Close()
	}
}
