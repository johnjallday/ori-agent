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
	"time"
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

// scansOf is a grey progressive JPEG that goes over all its pixels in each scan.
// A scan says only that nothing changes, in runs of up to 32,767 blocks.
func scansOf(side, scans int) []byte {
	segment := func(marker byte, body []byte) []byte {
		return append([]byte{0xff, marker, byte((len(body) + 2) >> 8), byte(len(body) + 2)}, body...)
	}
	out := []byte{0xff, 0xd8}
	out = append(out, segment(0xdb, append([]byte{0}, bytes.Repeat([]byte{1}, 64)...))...)
	out = append(out, segment(0xc2, []byte{8, byte(side >> 8), byte(side), byte(side >> 8), byte(side), 1, 1, 0x11, 0})...)
	table := append([]byte{0x10, 1}, make([]byte, 15)...)
	out = append(out, segment(0xc4, append(table, 0xe0))...)
	var bits []byte
	for left := ((side + 7) / 8) * ((side + 7) / 8); left > 0; {
		run := max(min(left, 32767), 16384)
		bits = append(bits, 0)
		for i := 13; i >= 0; i-- {
			bits = append(bits, byte((run-16384)>>i)&1)
		}
		left -= run
	}
	for len(bits)%8 != 0 {
		bits = append(bits, 1)
	}
	scan := segment(0xda, []byte{1, 1, 0, 1, 63, 0})
	for i := 0; i < len(bits); i += 8 {
		var b byte
		for _, bit := range bits[i : i+8] {
			b = b<<1 | bit
		}
		if scan = append(scan, b); b == 0xff {
			scan = append(scan, 0)
		}
	}
	return append(append(out, bytes.Repeat(scan, scans)...), 0xff, 0xd9)
}

func TestTileRefusesAJPEGThatRepeatsItsScans(t *testing.T) {
	if _, err := Tile(t.Context(), scansOf(5000, 16)); err != nil {
		t.Fatalf("16 scans of the largest picture: %v", err)
	}
	for _, data := range [][]byte{scansOf(5000, 17), scansOf(5000, 100_000), scansOf(1000, 401)} {
		start := time.Now()
		if _, err := Tile(t.Context(), data); !errors.Is(err, ErrTooLarge) || time.Since(start) > 2*time.Second {
			t.Errorf("%d bytes: %v after %v", len(data), err, time.Since(start))
		}
	}
}

func TestTileLeavesADecoderThatIsStillAtWork(t *testing.T) {
	slow := encodePNG(t, quarters(5000, 5000))
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Millisecond)
	defer cancel()
	if _, err := Tile(ctx, slow); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal(err)
	}
	if len(slot) != 1 {
		t.Fatal("the decoder ended, or gave its slot away while at work")
	}
	if _, err := Tile(t.Context(), encodePNG(t, quarters(80, 80))); err != nil {
		t.Fatal("the slot did not come back", err)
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
