package filesearch

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/platform"
)

func TestIndependentCapabilitiesAndEventLoss(t *testing.T) {
	t.Setenv(platform.NoDesktopOpenEnv, "1")
	caps := (&Service{}).Capabilities()
	if !caps.IndexedFilenames || caps.DesktopActions || caps.NativeSearch {
		t.Fatal(caps)
	}
	for _, flag := range []uint32{1, 2, 4, 8, 32, 64, 128} {
		if !needsReconciliation(flag | 0x10800) {
			t.Fatalf("loss ignored: %x", flag)
		}
	}
	if needsReconciliation(0x10800) {
		t.Fatal("ordinary rename requested full reconciliation")
	}
}
