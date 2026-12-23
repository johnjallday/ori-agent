//go:build darwin || linux

package backuprecovery

import (
	"context"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/pathselection"
)

// NoTimeMachine is for disposable test servers. It leaves the reader out and
// says so; without it the service gets the reader whenever this machine can
// build one, which is what the application relies on.
func TestNoTimeMachineLeavesTheReaderOutAndTheDefaultBuildsIt(t *testing.T) {
	build := func(t *testing.T, off bool) *Service {
		t.Helper()
		store, secrets := newLocalStoreFixture(t)
		service, err := newService(ServiceOptions{Database: store.db, Secrets: secrets, DataDir: store.root.path, WorkGate: store.work,
			Selections: pathselection.NewStore(), NoTimeMachine: off}, nil, time.Now)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			if err := service.Close(ctx); err != nil {
				t.Error("service did not drain", err)
			}
		})
		return service
	}

	without := build(t, true)
	want := "reader_unavailable"
	if !timeMachinePlatformSupported {
		want = "platform_unsupported"
	}
	if option := without.providerOptions()[0]; without.timeMachine != nil || option.ID != providerTimeMachine || option.Available || option.Reason != want {
		t.Fatalf("left out: reader=%v option=%+v, want none and %s", without.timeMachine != nil, option, want)
	}

	with := build(t, false)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	direct, err := newPlatformTimeMachineProvider(ctx, with.store.root.path)
	if err == nil {
		defer direct.close()
	}
	if built := with.timeMachine != nil; built != (err == nil) {
		t.Fatalf("default: service has a reader=%v, this machine can build one=%v", built, err == nil)
	}
}
