//go:build darwin && cgo

package awayreview

import (
	"os"
	"strings"
	"testing"
	"time"
)

func TestManualBatteryWarnings(t *testing.T) {
	// IOPS warning levels: none (1), early (2), final (3). Fail closed on unknown.
	if batteryHold(true, 1) != "" || batteryHold(false, 1) == "" {
		t.Fatal("only manual reviews should run on a healthy battery")
	}
	if batteryHold(true, 2) == "" || batteryHold(true, 3) == "" || batteryHold(true, 0) == "" {
		t.Fatal("missed a low battery warning or unavailable check")
	}
}

func TestBackgroundReaderQoS(t *testing.T) {
	result := make(chan bool, 1)
	go func() { result <- backgroundReader() }()
	if !<-result {
		t.Fatal("reader did not receive macOS background QoS")
	}
}

func TestMacSignals(t *testing.T) {
	if os.Getenv("ORI_OBSERVE_AWAY_MAC") != "1" {
		t.Skip("opt-in observation of the local Mac")
	}
	var w window
	for range 3 {
		idle := idleTime()
		s := resources(t.Context(), false)
		t.Logf("idle %v, CPU ticks %v, wait: %s", idle, s.cpu, w.check(time.Now(), s))
		// Probe independently: battery or memory pressure normally short-circuits ps.
		for name, reason := range map[string]string{"memory": memoryHold(), "power": powerHold(false), "media": mediaHold(t.Context()), "manual": resources(t.Context(), true).block} {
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
