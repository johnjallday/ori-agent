package picture

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"math/rand/v2"
	"testing"
)

func noise(w, h int) *image.RGBA {
	m := image.NewRGBA(image.Rect(0, 0, w, h))
	r := rand.New(rand.NewPCG(1, 2))
	for i := range m.Pix {
		m.Pix[i] = uint8(r.Uint32()) | uint8(255*b2i(i%4 == 3))
	}
	return m
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

func TestTileIsSmallUprightAndOnlyPixels(t *testing.T) {
	out, err := Tile(t.Context(), encodeJPEG(t, quarters(1200, 630), 6))
	if err != nil {
		t.Fatal(err)
	}
	m, err := jpeg.Decode(bytes.NewReader(out))
	if err != nil {
		t.Fatal(err)
	}
	if m.Bounds().Size() != image.Pt(252, TileEdge) {
		t.Fatalf("size: %v", m.Bounds().Size())
	}
	checkCorners(t, m, [4]color.RGBA{blue, red, yellow, green})
	for _, mark := range []string{"Exif", gpsMark} {
		if bytes.Contains(out, []byte(mark)) {
			t.Fatalf("the copy carries %q", mark)
		}
	}
}

// What a tile is given back by the page is made again, so that must be stable.
func TestTheSameBytesGiveTheSameTile(t *testing.T) {
	data := encodePNG(t, noise(700, 500))
	first, err := Tile(t.Context(), data)
	if err != nil {
		t.Fatal(err)
	}
	second, err := Tile(t.Context(), data)
	if err != nil || !bytes.Equal(first, second) {
		t.Fatalf("two copies of one picture differ: %v", err)
	}
	if len(first) > TileMaxBytes {
		t.Fatalf("%d bytes", len(first))
	}
	if again, err := Tile(t.Context(), first); err != nil || len(again) > TileMaxBytes {
		t.Fatalf("a tile of a tile: %d bytes, %v", len(again), err)
	}
}

func TestTileRefusals(t *testing.T) {
	header := binary.BigEndian.AppendUint32(nil, 6000)
	header = binary.BigEndian.AppendUint32(header, 4200)
	huge := append([]byte("\x89PNG\r\n\x1a\n"), pngChunk("IHDR", append(header, 8, 2, 0, 0, 0))...)
	heic := append([]byte("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic"), make([]byte, 64)...)
	for name, tc := range map[string]struct {
		data []byte
		want error
	}{
		"nothing":            {nil, ErrUnreadable},
		"a web page":         {[]byte("<!doctype html><title>Not here</title>"), ErrUnreadable},
		"svg":                {[]byte(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"/>`), ErrUnreadable},
		"heic":               {heic, ErrUnreadable},
		"one pixel":          {encodePNG(t, quarters(1, 1)), ErrUnreadable},
		"a line":             {encodePNG(t, quarters(4000, 60)), ErrUnreadable},
		"cut short":          {encodeJPEG(t, quarters(400, 400), 0)[:900], ErrUnreadable},
		"25,200,000 pixels":  {append(huge, pngChunk("IDAT", nil)...), ErrTooLarge},
		"a file over 10 MiB": {append(encodePNG(t, quarters(80, 80)), make([]byte, MaxFileBytes)...), ErrTooLarge},
	} {
		if out, err := Tile(t.Context(), tc.data); !errors.Is(err, tc.want) || out != nil {
			t.Errorf("%s: %d bytes, %v", name, len(out), err)
		}
	}
	if _, err := Tile(t.Context(), encodePNG(t, quarters(4000, 400))); err != nil {
		t.Errorf("a wide picture: %v", err)
	}
}

func TestTileEndsWithItsContextAndGivesTheSlotBack(t *testing.T) {
	slot <- struct{}{} // another picture is being decoded
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := Tile(ctx, encodePNG(t, quarters(80, 80))); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	<-slot
	if _, err := Tile(ctx, encodePNG(t, quarters(80, 80))); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if _, err := Tile(t.Context(), encodePNG(t, quarters(80, 80))); err != nil {
		t.Fatal(err)
	}
}
