package fileparser

import (
	"errors"
	"testing"
	"time"
)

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
