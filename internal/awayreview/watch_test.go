package awayreview

import (
	"context"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"testing"
	"time"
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
	if !mediaOpen("/Applications/Logic Pro.app/Contents/MacOS/Logic Pro\n") || mediaOpen("/bin/ps\n") {
		t.Fatal("media detector")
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
	s.Close()
	next := New(s.db, s.resolve, s.host)
	defer next.Close()
	next.idle = func() time.Duration { return time.Hour }
	next.resources = func(context.Context) sample { return sample{} }
	view, err = next.Do(t.Context(), "me", Request{Action: "view"})
	if err != nil || view.State != "paused" || next.worker != nil {
		t.Fatal(view, err)
	}
	view, err = next.Do(t.Context(), "me", Request{Action: "resume", Revision: view.Revision})
	if err != nil || view.State != "waiting" {
		t.Fatal(view, err)
	}
	for deadline := time.Now().Add(time.Second); time.Now().Before(deadline); time.Sleep(time.Millisecond) {
		if _, r := next.worker.status(); r == "Waiting for other Ori work to finish." {
			return
		}
	}
	t.Fatal("no busy reason")
}
