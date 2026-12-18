package awayreview

import (
	"context"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/johnjallday/ori-agent/internal/resetstate"
)

func TestQuietNeedsContinuousSamples(t *testing.T) {
	var w window
	now := time.Now()
	var v sample
	for i := 0; i <= 60; i++ {
		v.cpu[2] += 80
		v.cpu[0] += 20
		got := w.check(now, v)
		if (got == "") != (i == 60) {
			t.Fatalf("sample %d: %q", i, got)
		}
		now = now.Add(2 * time.Second)
	}
	v.cpu[2] += 75
	v.cpu[0] += 25
	if w.check(now, v) == "" {
		t.Fatal("25% must yield")
	}
	v.block = "power check unavailable"
	if w.check(now, v) != v.block {
		t.Fatal("missing check")
	}
	v.block = ""
	v.cpu[2] += 100
	if w.check(now.Add(time.Hour), v) == "" {
		t.Fatal("sleep counted as quiet")
	}
}

func TestManualCPUStartsImmediatelyAndRecoversWithoutQuietWindow(t *testing.T) {
	w := window{manual: true}
	now := time.Now()
	v := sample{cpu: [4]uint32{999, 0, 1, 0}}
	check := func(load uint32, want string) {
		t.Helper()
		now = now.Add(2 * time.Second)
		v.cpu[0] += load
		v.cpu[2] += 100 - load
		if got := w.check(now, v); got != want {
			t.Fatalf("load %d: got %q, want %q", load, got, want)
		}
	}
	const busy = "High CPU use. Resumes below 80%."
	check(100, "") // No prior interval; never use the load since boot.
	check(89, "")
	check(90, busy)
	check(80, busy)
	check(79, "")
	now = now.Add(time.Hour)
	check(20, "Checking current CPU use.")
	check(50, "")
	if got := w.check(now.Add(time.Second), v); got == "" {
		t.Fatal("accepted stalled CPU counters")
	}
}

func TestMediaOpenUsesHostAudioNamesAndRenderingProcesses(t *testing.T) {
	for _, name := range []string{"Logic Pro", "REAPER", "Pro Tools", "FL Studio", "Live", "ffmpeg", "OBS", "QuickTime Player"} {
		if got := mediaApp("/bin/ps\n/Applications/Editor.app/Contents/MacOS/" + name + "\n"); got != name {
			t.Errorf("matched %q as %q", name, got)
		}
	}
	if mediaApp("/bin/ps\n/usr/bin/git\n") != "" {
		t.Fatal("ordinary processes held the review")
	}
}

func TestYieldDuringReadThenPauseOnReturn(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		gate := new(resetstate.WorkGate)
		var busy, returned atomic.Bool
		busy.Store(true)
		var ticks uint32
		reads, canceled := 0, 0
		s := &Service{
			host: Host{Gate: gate, Busy: busy.Load},
			idle: func() time.Duration {
				if returned.Load() {
					return 0
				}
				return time.Hour
			},
			resources: func(context.Context, bool) sample { ticks += 100; return sample{cpu: [4]uint32{0, 0, ticks, 0}} },
			review: func(ctx context.Context, _ string, _ session) error {
				reads++
				<-ctx.Done()
				canceled++
				return ctx.Err()
			},
		}
		poll, err := gate.EnterReadRequest()
		if err != nil {
			t.Fatal(err)
		}
		defer poll()
		s.start("me", session{ID: "run"}, time.Now())
		defer s.Close()
		advance := func(d time.Duration) { time.Sleep(d); synctest.Wait() }
		advance(121 * time.Second)
		if reads != 0 {
			t.Fatal("ran while busy")
		}
		busy.Store(false)
		advance(time.Second)
		if reads != 1 {
			t.Fatal("quiet Mac did not start work")
		}
		busy.Store(true)
		advance(200 * time.Millisecond)
		if canceled != 1 || gate.Snapshot().Active != 1 || gate.Snapshot().ReadRequests != 1 {
			t.Fatal("review did not yield")
		}
		busy.Store(false)
		advance(time.Second)
		returned.Store(true)
		advance(200 * time.Millisecond)
		if state, _ := s.worker.status(); state != "paused" || reads != 2 || canceled != 2 {
			t.Fatalf("%s: reads=%d, canceled=%d", state, reads, canceled)
		}
	})
}

func TestManualSwitchToleratesInputButYieldsToOtherWork(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var busy, pressure atomic.Bool
		var ticks uint32
		gate := new(resetstate.WorkGate)
		var reads, canceled atomic.Int32
		s := &Service{
			host: Host{Gate: gate, Busy: busy.Load},
			idle: func() time.Duration { return 0 },
			resources: func(_ context.Context, manual bool) sample {
				ticks += 50
				v := sample{cpu: [4]uint32{ticks, 0, ticks, 0}}
				if !manual {
					v.block = "QuickTime Player is open."
				} else if pressure.Load() {
					v.block = memoryPressure
				}
				return v
			},
			review: func(ctx context.Context, _ string, _ session) error {
				reads.Add(1)
				<-ctx.Done()
				canceled.Add(1)
				return ctx.Err()
			},
		}
		s.start("me", session{ID: "run", KeepRunning: true}, time.Now())
		defer s.Close()
		check := func(after time.Duration, want string, started, stopped int32) {
			t.Helper()
			time.Sleep(after)
			synctest.Wait()
			if state, reason := s.worker.status(); state != want || reads.Load() != started || canceled.Load() != stopped {
				t.Fatalf("%s: %s, reads %d canceled %d", state, reason, reads.Load(), canceled.Load())
			}
		}
		check(0, "running", 1, 0)
		pressure.Store(true)
		check(3*time.Second, "waiting", 1, 1)
		if _, reason := s.worker.status(); reason != memoryPressure {
			t.Fatal(reason)
		}
		pressure.Store(false)
		check(2*time.Second, "running", 2, 1)
		busy.Store(true)
		check(time.Second, "waiting", 2, 2)
		busy.Store(false)
		check(time.Second, "running", 3, 2)
		s.worker.stop()
		if canceled.Load() != 3 || gate.Snapshot().Active != 0 {
			t.Fatal("switch did not join the reader")
		}
	})
}

func TestInputDuringValidationAndRevocationAtResume(t *testing.T) {
	s, scope := fixture(t)
	sel := Selection{Key: "documents", Proof: scope.proof("me", "documents"), Contents: true}
	// The last input was after confirmation, but before worker launch.
	s.idle = func() time.Duration { return time.Second }
	run := session{ID: "run", State: "waiting", Selected: []Selection{sel}}
	if err := s.save(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	s.start("me", run, time.Now().Add(-2*time.Second))
	select {
	case <-s.worker.done:
	case <-time.After(time.Second):
		t.Fatal("missed return during validation")
	}
	scope.Instance = "revoked"
	if _, err := s.Do(t.Context(), "me", Request{Action: "resume", Revision: s.revision}); err != nil {
		t.Fatal(err)
	}
	scope.Instance = "seat"
	v, err := s.Do(t.Context(), "me", Request{Action: "view"})
	if err != nil || v.Folders[0].Problem != revoked {
		t.Fatal(v, err)
	}
	if allowed, err := s.inventory(t.Context(), "me", run.ID, sel); err != nil || allowed {
		t.Fatal(allowed, err)
	}
}

func TestReturnWhileWaitingAndRestart(t *testing.T) {
	s, _ := fixture(t)
	s.host = Host{Gate: &resetstate.WorkGate{}, Busy: func() bool { return true }}
	s.idle = func() time.Duration { return 0 }
	view, err := s.Do(t.Context(), "me", Request{Action: "view"})
	if err != nil {
		t.Fatal(err)
	}
	view, err = s.Do(t.Context(), "me", Request{Action: "activate", Revision: view.Revision, Selected: []Selection{view.Folders[0].Selection}})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-s.worker.done:
	case <-time.After(time.Second):
		t.Fatal("did not pause")
	}
	view, err = s.Do(t.Context(), "me", Request{Action: "view"})
	if err != nil || view.State != "paused" {
		t.Fatal(view, err)
	}
	// The return can be the pointer movement to turn the switch off.
	view, err = s.Do(t.Context(), "me", Request{Action: "pause", Revision: view.Revision})
	if err != nil || view.State != "paused" {
		t.Fatal(view, err)
	}
	s.Close()
	next := New(s.db, s.resolve, s.host)
	defer next.Close()
	next.idle = func() time.Duration { return time.Hour }
	next.resources = func(context.Context, bool) sample { return sample{} }
	view, err = next.Do(t.Context(), "me", Request{Action: "view"})
	if err != nil || view.State != "paused" || next.worker != nil {
		t.Fatal(view, err)
	}
	view, err = next.Do(t.Context(), "me", Request{Action: "resume", Revision: view.Revision})
	if err != nil || view.State != "waiting" {
		t.Fatal(view, err)
	}
	for deadline := time.Now().Add(time.Second); time.Now().Before(deadline); time.Sleep(time.Millisecond) {
		if _, r := next.worker.status(); r == "Other Ori work is running." {
			return
		}
	}
	t.Fatal("no busy reason")
}
