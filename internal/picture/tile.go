package picture

import (
	"bytes"
	"context"
	"image/jpeg"
)

const (
	// TileEdge is the longest side of a tile's copy.
	TileEdge = 480
	// TileMaxBytes is the largest copy Tile returns.
	TileMaxBytes = 128 << 10

	// tileMaxPixels is below MaxPixels: this picture came from a site, not from
	// the person, and a page's preview is about a megapixel.
	tileMaxPixels = 25_000_000
	// tileMinSide refuses what would show as nothing: a counting pixel, a line.
	tileMinSide = 32
)

// Tile returns the small copy of a picture that Ori may keep and show on a tile.
// It is for bytes a site sent: JPEG, PNG, GIF and WebP only, so they never reach
// the system's HEIC decoder. The same bytes always give the same copy.
//
// It returns when ctx is done, even while a decoder is still at work. That
// decoder keeps the slot until it ends, so there is never a second one.
func Tile(ctx context.Context, data []byte) ([]byte, error) {
	select {
	case slot <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if err := ctx.Err(); err != nil {
		<-slot
		return nil, err
	}
	type result struct {
		out []byte
		err error
	}
	done := make(chan result, 1)
	go func() {
		defer func() { <-slot }()
		out, err := tile(data)
		done <- result{out, err}
	}()
	select {
	case r := <-done:
		return r.out, r.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func tile(data []byte) (out []byte, err error) {
	defer func() {
		if recover() != nil {
			out, err = nil, ErrUnreadable
		}
	}()
	img, turn, err := decode(data, tileMaxPixels)
	if err != nil {
		return nil, err
	}
	small := upright(shrink(img, TileEdge), turn)
	if min(small.Rect.Dx(), small.Rect.Dy()) < tileMinSide {
		return nil, ErrUnreadable
	}
	for _, quality := range []int{80, 60, 40, 20} {
		var b bytes.Buffer
		if err := jpeg.Encode(&b, small, &jpeg.Options{Quality: quality}); err != nil {
			return nil, ErrUnreadable
		}
		if b.Len() <= TileMaxBytes {
			return b.Bytes(), nil
		}
	}
	return nil, ErrTooLarge
}
