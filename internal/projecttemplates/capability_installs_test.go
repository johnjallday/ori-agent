package projecttemplates

import (
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// TestNormalizeCapabilityInstalls_AcceptsOnlyCompiledCapabilities is the FR-14
// boundary at the authoring layer: a manifest may SELECT a built-in capability,
// never introduce one. Anything the compiled registry does not know is dropped.
func TestNormalizeCapabilityInstalls_AcceptsOnlyCompiledCapabilities(t *testing.T) {
	installs, warnings := normalizeCapabilityInstalls([]CapabilityInstall{
		{ID: "backup-recovery", Source: "backup-preset"},
		{ID: "totally-made-up"},
	})

	if len(installs) != 1 {
		t.Fatalf("expected only the compiled capability to survive, got %+v", installs)
	}
	if installs[0].ID != workspace.CapabilityBackupRecovery {
		t.Fatalf("unexpected capability: %q", installs[0].ID)
	}
	if installs[0].Source != "backup-preset" {
		t.Fatalf("source not preserved: %q", installs[0].Source)
	}

	// Dropped, but not silently: a blueprint whose whole purpose is to create a
	// Backup & Recovery workspace, that quietly creates an ordinary one because of a
	// typo, is worse than a visible complaint.
	if len(warnings) != 1 || !strings.Contains(warnings[0], "totally-made-up") {
		t.Fatalf("expected a warning naming the unknown capability, got %v", warnings)
	}
}

func TestNormalizeCapabilityInstalls_NormalizesAndDeduplicates(t *testing.T) {
	installs, _ := normalizeCapabilityInstalls([]CapabilityInstall{
		{ID: "  BACKUP-RECOVERY  ", Source: "  Blueprint  "},
		{ID: "backup-recovery", Source: "in-place"},
	})

	if len(installs) != 1 {
		t.Fatalf("expected one record per capability, got %+v", installs)
	}
	if installs[0].ID != "backup-recovery" {
		t.Fatalf("id not normalized: %q", installs[0].ID)
	}
	if installs[0].Source != "blueprint" {
		t.Fatalf("source not normalized, or first-seen did not win: %q", installs[0].Source)
	}
}

func TestNormalizeCapabilityInstalls_HandlesAbsentAndBlank(t *testing.T) {
	if installs, warnings := normalizeCapabilityInstalls(nil); installs != nil || warnings != nil {
		t.Fatalf("no declaration should yield nothing: %+v %v", installs, warnings)
	}
	installs, warnings := normalizeCapabilityInstalls([]CapabilityInstall{{ID: "   "}})
	if installs != nil {
		t.Fatalf("a blank id should be dropped: %+v", installs)
	}
	if len(warnings) != 1 {
		t.Fatalf("expected a warning for the blank id, got %v", warnings)
	}
}
