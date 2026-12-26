package fileparser

import (
	"errors"
	"slices"
	"testing"
	"time"
)

// Under go test -race a worker is this binary, built with the race detector,
// which sleeps a second at exit unless told not to. That second came out of
// every worker's wall: a quarter of the HEIC worker's.
func TestWorkersAreToldToSkipTheRaceDetectorsExitSleep(t *testing.T) {
	if env := workerEnv(); !slices.Contains(env, "GORACE=atexit_sleep_ms=0") {
		t.Fatalf("worker environment: %q", env)
	}
}

func TestAStoppedHEICWorkerSaysNothingAboutThePicture(t *testing.T) {
	if !nativeHEIC {
		t.Skip("no HEIC decoder in this build")
	}
	if _, err := DecodeHEIC(t.Context(), []byte("not a picture")); !errors.Is(err, ErrParseFailed) {
		t.Fatalf("a bad picture: %v", err)
	}
	wall := heicWall
	t.Cleanup(func() { heicWall = wall })
	heicWall = time.Nanosecond
	if _, err := DecodeHEIC(t.Context(), []byte("not a picture")); !errors.Is(err, ErrPictureUnfinished) {
		t.Fatalf("a stopped worker: %v", err)
	}
}
