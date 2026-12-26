package fileparser

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/jpeg"
	"io"
	"testing"
	"time"
)

const (
	// PictureFileBytes is the largest picture file read, the composer's own
	// limit for one attachment.
	PictureFileBytes = 10 << 20
	// PictureMaxPixels lets an iPhone's 12, 24 and 48 megapixel photos through
	// (the last is 8064 x 6048). internal/picture applies it to every kind.
	PictureMaxPixels = 50_000_000
	// PictureEdge is the longest side of a prepared copy.
	PictureEdge = 1568
	// PictureQuality is the JPEG quality of a prepared copy.
	PictureQuality = 88

	heicMode       = "--ori-private-heic"
	heicTooLarge   = "too large"
	heicUnreadable = "unreadable"
)

// heicWall is how long the worker may take. Only a test changes it.
var heicWall = 4 * time.Second

// LengthenHEICWall gives one test's HEIC workers d, and puts Ori's own limit
// back when that test ends. It is for a test of what a large photo becomes: on
// a machine busy with other tests, how long its worker takes says how busy the
// machine is, not what the picture costs. Only a test has a testing.TB, so Ori
// cannot call it. Not for tests that run in parallel.
func LengthenHEICWall(t testing.TB, d time.Duration) {
	t.Helper()
	wall := heicWall
	heicWall = d
	t.Cleanup(func() { heicWall = wall })
}

var (
	// ErrPictureTooLarge is a picture with more pixels than PictureMaxPixels.
	ErrPictureTooLarge = errors.New("picture is too large")
	// ErrPictureUnfinished is a worker that ran out of time or was stopped. It
	// says nothing about the picture.
	ErrPictureUnfinished = errors.New("picture could not be read to the end")
	// ErrHEICUnavailable is a system, or a build, with no HEIC decoder.
	ErrHEICUnavailable = errors.New("HEIC cannot be decoded on this system")
)

// DecodeHEIC returns an upright JPEG of a HEIC picture, at most PictureEdge on
// its longest side and with no metadata. The picture is decoded only in the
// disposable worker, never in this process.
func DecodeHEIC(ctx context.Context, data []byte) ([]byte, error) {
	if !nativeHEIC {
		return nil, ErrHEICUnavailable
	}
	if len(data) > PictureFileBytes {
		return nil, ErrPictureTooLarge
	}
	raw, problem := runPDFWorker(ctx, data, heicWall, heicMode)
	if problem != "" {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		return nil, ErrPictureUnfinished
	}
	switch string(raw) {
	case heicTooLarge:
		return nil, ErrPictureTooLarge
	case heicUnreadable:
		return nil, ErrParseFailed
	}
	c, err := jpeg.DecodeConfig(bytes.NewReader(raw))
	if err != nil || max(c.Width, c.Height) > PictureEdge {
		return nil, ErrParseFailed
	}
	return raw, nil
}

// writeHEIC is the worker's half. Go encodes the bare pixels, so nothing the
// photo carried beside them, its location included, can reach the copy.
func writeHEIC(data []byte, out io.Writer) int {
	pix := image.NewRGBA(image.Rect(0, 0, PictureEdge, PictureEdge))
	w, h, err := drawHEIC(data, pix)
	refusal := ""
	if errors.Is(err, ErrPictureTooLarge) {
		refusal = heicTooLarge
	} else if err != nil || w < 1 || h < 1 || w > PictureEdge || h > PictureEdge {
		refusal = heicUnreadable
	}
	if refusal != "" {
		if _, err := io.WriteString(out, refusal); err != nil {
			return 2
		}
		return 0
	}
	if jpeg.Encode(out, pix.SubImage(image.Rect(0, 0, w, h)), &jpeg.Options{Quality: PictureQuality}) != nil {
		return 2
	}
	return 0
}
