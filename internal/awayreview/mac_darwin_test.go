//go:build darwin && cgo

package awayreview

import (
	"os"
	"strings"
	"testing"
	"time"
)

func TestMacSignals(t *testing.T) {
	if os.Getenv("ORI_OBSERVE_AWAY_MAC") != "1" {
		t.Skip("opt-in observation of the local Mac")
	}
	var w window
	for range 3 {
		idle := idleTime()
		s := resources(t.Context())
		t.Logf("idle %v, CPU ticks %v, wait: %s", idle, s.cpu, w.check(time.Now(), s))
		// Probe independently: battery or memory pressure normally short-circuits ps.
		for name, reason := range map[string]string{"memory": memoryHold(), "power": powerHold(), "media": mediaHold(t.Context())} {
			t.Logf("%s hold: %q", name, reason)
			if strings.Contains(reason, "unavailable") {
				t.Error(reason)
			}
		}
		if idle < 0 || s.cpu == [4]uint32{} || strings.Contains(s.block, "unavailable") {
			t.Fatal("Mac checks unavailable")
		}
		time.Sleep(time.Second)
	}
}
