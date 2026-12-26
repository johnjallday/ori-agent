package fileparser

import (
	"errors"
	"testing"
	"time"
)

// Ori gives the HEIC worker four seconds. A test of another package can give
// its own workers longer, and only until it ends.
func TestOnlyATestLengthensTheHEICWall(t *testing.T) {
	if heicWall != 4*time.Second {
		t.Fatalf("Ori's wall: %v", heicWall)
	}
	t.Run("lengthened", func(t *testing.T) {
		LengthenHEICWall(t, time.Minute)
		if heicWall != time.Minute {
			t.Fatalf("the lengthened wall: %v", heicWall)
		}
	})
	if heicWall != 4*time.Second {
		t.Fatalf("the wall after that test: %v", heicWall)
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
