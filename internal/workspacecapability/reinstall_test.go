package workspacecapability

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Reinstalling creates a FRESH record. It must not resurrect the folder grant,
// the watcher, or the schedule the previous install had: an uninstall the user
// performed to stop Ori touching a folder cannot be undone by an install that
// silently picks the folder back up (FR-29, FR-30).
func TestReinstall_StartsFromNothing(t *testing.T) {
	service, _, store := removalFixture(t,
		workspace.CapabilityResource{Kind: workspace.ResourceDirectoryReference, ID: "ref-1"},
		workspace.CapabilityResource{Kind: workspace.ResourceMCPBinding, ID: "binding-1"})

	original, ok := store.workspaces["ws-1"].GetInstalledCapability(workspace.CapabilityBackupRecovery)
	if !ok {
		t.Fatal("fixture has no install record")
	}
	if _, err := service.Remove("ws-1", workspace.CapabilityBackupRecovery); err != nil {
		t.Fatalf("Remove: %v", err)
	}

	result, err := service.Install(InstallRequest{
		WorkspaceID:  "ws-1",
		CapabilityID: workspace.CapabilityBackupRecovery,
		Source:       workspace.InstallSourceInPlace,
	})
	if err != nil {
		t.Fatalf("reinstall: %v", err)
	}
	if result.AlreadyInstalled {
		t.Fatal("a reinstall after removal must create a new record, not report the old one")
	}

	fresh := result.Record
	if len(fresh.OwnedResources) != 0 {
		t.Errorf("the new record inherited resources from the old install: %v", fresh.OwnedResources)
	}
	if fresh.InstalledAt.Before(original.InstalledAt) {
		t.Error("the new record should carry its own install time")
	}
	if !fresh.Active() {
		t.Error("the reinstalled record must not still be a tombstone")
	}
}

// Removing and reinstalling repeatedly must not accumulate records: the
// per-workspace install limit is a real constraint, not a first-time-only one.
func TestReinstall_LeavesExactlyOneRecord(t *testing.T) {
	service, _, store := removalFixture(t)

	for range 3 {
		if _, err := service.Remove("ws-1", workspace.CapabilityBackupRecovery); err != nil {
			t.Fatalf("Remove: %v", err)
		}
		if _, err := service.Install(InstallRequest{
			WorkspaceID:  "ws-1",
			CapabilityID: workspace.CapabilityBackupRecovery,
			Source:       workspace.InstallSourceInPlace,
		}); err != nil {
			t.Fatalf("Install: %v", err)
		}
	}

	count := 0
	for _, record := range store.workspaces["ws-1"].InstalledCapabilities {
		if workspace.NormalizeCapabilityID(record.ID) == workspace.CapabilityBackupRecovery {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("backup-recovery records = %d, want exactly 1", count)
	}
}

// A removal marker must not outlive an explicit reinstall: the user changing
// their mind is exactly the case it must not block.
func TestRemovalMarker_IsClearedByAnExplicitInstall(t *testing.T) {
	service, _, store := removalFixture(t)

	if _, err := service.Remove("ws-1", workspace.CapabilityBackupRecovery); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if !store.workspaces["ws-1"].CapabilityWasRemoved(workspace.CapabilityBackupRecovery) {
		t.Fatal("removal should be recorded so the backfill leaves it alone")
	}

	if _, err := service.Install(InstallRequest{
		WorkspaceID:  "ws-1",
		CapabilityID: workspace.CapabilityBackupRecovery,
		Source:       workspace.InstallSourceInPlace,
	}); err != nil {
		t.Fatalf("Install: %v", err)
	}
	if store.workspaces["ws-1"].CapabilityWasRemoved(workspace.CapabilityBackupRecovery) {
		t.Error("an explicit reinstall must clear the removal marker")
	}
}
