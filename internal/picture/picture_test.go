package picture

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"image"
	"image/color"
	"image/color/palette"
	"image/draw"
	"image/gif"
	"image/jpeg"
	"image/png"
	"os"
	"testing"

	"github.com/johnjallday/ori-agent/internal/fileparser"
)

// The HEIC worker is this same binary, started again.
func TestMain(m *testing.M) {
	if handled, code := fileparser.RunReviewPDFWorker(os.Args[1:]); handled {
		os.Exit(code)
	}
	os.Exit(m.Run())
}

var (
	red    = color.RGBA{220, 30, 30, 255}
	green  = color.RGBA{30, 200, 30, 255}
	blue   = color.RGBA{30, 30, 220, 255}
	yellow = color.RGBA{230, 220, 30, 255}
)

// quarters is a picture whose four corners differ, so any turn or mirror shows.
func quarters(w, h int) *image.RGBA {
	m := image.NewRGBA(image.Rect(0, 0, w, h))
	fill := func(r image.Rectangle, c color.Color) { draw.Draw(m, r, image.NewUniform(c), image.Point{}, draw.Src) }
	fill(image.Rect(0, 0, w/2, h/2), red)
	fill(image.Rect(w/2, 0, w, h/2), green)
	fill(image.Rect(0, h/2, w/2, h), blue)
	fill(image.Rect(w/2, h/2, w, h), yellow)
	return m
}

// exifBlock holds an orientation and a GPS directory, as a phone's photo does.
func exifBlock(turn int) []byte {
	var b bytes.Buffer
	b.WriteString("MM\x00\x2a")
	put := func(v any) { _ = binary.Write(&b, binary.BigEndian, v) }
	put(uint32(8))
	put(uint16(2))
	put([]uint16{0x0112, 3})
	put(uint32(1))
	put([]uint16{uint16(turn), 0})
	put([]uint16{0x8825, 4}) // GPS directory
	put([]uint32{1, 38})
	put(uint32(0))
	const data = 38 + 2 + 5*12 + 4
	put(uint16(5))
	put([]uint16{1, 2}) // latitude north
	put(uint32(2))
	b.WriteString("N\x00\x00\x00")
	put([]uint16{2, 5}) // latitude
	put([]uint32{3, data})
	put([]uint16{3, 2}) // longitude east
	put(uint32(2))
	b.WriteString("E\x00\x00\x00")
	put([]uint16{4, 5}) // longitude
	put([]uint32{3, data + 24})
	put([]uint16{0x001d, 2}) // date
	put([]uint32{11, data + 48})
	put(uint32(0))
	put([]uint32{37, 1, 30, 1, 0, 1})
	put([]uint32{127, 1, 0, 1, 0, 1})
	b.WriteString(gpsMark + "\x00")
	return b.Bytes()
}

const gpsMark = "2026:12:21"

func encodeJPEG(t testing.TB, m image.Image, turn int) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := jpeg.Encode(&b, m, &jpeg.Options{Quality: 92}); err != nil {
		t.Fatal(err)
	}
	if turn == 0 {
		return b.Bytes()
	}
	body := append([]byte("Exif\x00\x00"), exifBlock(turn)...)
	out := binary.BigEndian.AppendUint16([]byte("\xff\xd8\xff\xe1"), uint16(len(body)+2))
	return append(append(out, body...), b.Bytes()[2:]...)
}

func encodePNG(t testing.TB, m image.Image) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, m); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func pngChunk(id string, data []byte) []byte {
	out := binary.BigEndian.AppendUint32(nil, uint32(len(data)))
	out = append(append(out, id...), data...)
	return binary.BigEndian.AppendUint32(out, crc32.ChecksumIEEE(out[4:]))
}

// prepared decodes a copy after checking what every copy must be.
func prepared(t testing.TB, data []byte) image.Image {
	t.Helper()
	out, err := Prepare(context.Background(), data)
	if err != nil {
		t.Fatal(err)
	}
	m, err := jpeg.Decode(bytes.NewReader(out))
	if err != nil {
		t.Fatalf("the copy is not a JPEG: %v", err)
	}
	if s := m.Bounds().Size(); max(s.X, s.Y) > Edge {
		t.Fatalf("the copy is %v", s)
	}
	for _, mark := range []string{"Exif", gpsMark, "http://ns.adobe.com", "ICC_PROFILE"} {
		if bytes.Contains(out, []byte(mark)) {
			t.Fatalf("the copy carries metadata: %q", mark)
		}
	}
	return m
}

func near(a, b color.Color) bool {
	ar, ag, ab, _ := a.RGBA()
	br, bg, bb, _ := b.RGBA()
	for _, d := range []int{int(ar) - int(br), int(ag) - int(bg), int(ab) - int(bb)} {
		if d > 40<<8 || d < -40<<8 {
			return false
		}
	}
	return true
}

func checkCorners(t testing.TB, m image.Image, want [4]color.RGBA) {
	t.Helper()
	b := m.Bounds()
	x, y := b.Dx()/4, b.Dy()/4
	for i, at := range []image.Point{{x, y}, {b.Dx() - x, y}, {x, b.Dy() - y}, {b.Dx() - x, b.Dy() - y}} {
		if got := m.At(at.X, at.Y); !near(got, want[i]) {
			t.Errorf("corner %d is %v, want %v", i, got, want[i])
		}
	}
}

func TestCopyIsUprightSmallAndCarriesNoLocation(t *testing.T) {
	// The corners as they must appear, for each way a photo can be stored.
	for turn, want := range map[int][4]color.RGBA{
		1: {red, green, blue, yellow},
		2: {green, red, yellow, blue},
		3: {yellow, blue, green, red},
		4: {blue, yellow, red, green},
		5: {red, blue, green, yellow},
		6: {blue, red, yellow, green},
		7: {yellow, green, blue, red},
		8: {green, yellow, red, blue},
	} {
		stored := encodeJPEG(t, quarters(2400, 1200), turn)
		if !bytes.Contains(stored, []byte(gpsMark)) {
			t.Fatal("the fixture carries no location")
		}
		m := prepared(t, stored)
		size := image.Pt(Edge, Edge/2)
		if turn >= 5 {
			size = image.Pt(Edge/2, Edge)
		}
		if m.Bounds().Size() != size {
			t.Errorf("orientation %d: %v, want %v", turn, m.Bounds().Size(), size)
		}
		checkCorners(t, m, want)
	}
}

func TestSmallPictureKeepsItsSize(t *testing.T) {
	m := prepared(t, encodePNG(t, quarters(120, 80)))
	if m.Bounds().Size() != image.Pt(120, 80) {
		t.Fatalf("size: %v", m.Bounds().Size())
	}
	checkCorners(t, m, [4]color.RGBA{red, green, blue, yellow})
}

func TestVeryLongPictureKeepsAPixelOfWidth(t *testing.T) {
	if s := prepared(t, encodePNG(t, quarters(4, 20000))).Bounds().Size(); s != image.Pt(1, Edge) {
		t.Fatalf("size: %v", s)
	}
}

func TestScalingAveragesTheAreaItCovers(t *testing.T) {
	// One-pixel stripes: a scaler that skips pixels gives black or white.
	m := image.NewGray(image.Rect(0, 0, 3000, 2000))
	for y := range 2000 {
		for x := range 3000 {
			m.SetGray(x, y, color.Gray{uint8(255 * (x & 1))})
		}
	}
	out := shrink(m, Edge)
	for _, at := range []image.Point{{0, 0}, {700, 500}, {Edge - 1, out.Bounds().Dy() - 1}} {
		if v := out.RGBAAt(at.X, at.Y).R; v < 60 || v > 196 {
			t.Errorf("%v is %d", at, v)
		}
	}
	white := image.NewGray(image.Rect(0, 0, 3001, 1999))
	draw.Draw(white, white.Bounds(), image.White, image.Point{}, draw.Src)
	for i, v := range shrink(white, Edge).Pix {
		if v != 255 {
			t.Fatalf("white became %d at %d", v, i)
		}
	}
}

func TestTransparencyIsLaidOnWhite(t *testing.T) {
	m := image.NewNRGBA(image.Rect(0, 0, 60, 60))
	draw.Draw(m, image.Rect(0, 0, 30, 60), image.NewUniform(red), image.Point{}, draw.Src)
	out := prepared(t, encodePNG(t, m))
	if !near(out.At(10, 30), red) || !near(out.At(50, 30), color.White) {
		t.Fatalf("got %v and %v", out.At(10, 30), out.At(50, 30))
	}
}

func TestPNGOrientationIsHonoured(t *testing.T) {
	raw := encodePNG(t, quarters(200, 100))
	const header = 8 + 25 // signature and IHDR
	data := append(bytes.Clone(raw[:header]), pngChunk("eXIf", exifBlock(6))...)
	m := prepared(t, append(data, raw[header:]...))
	if m.Bounds().Size() != image.Pt(100, 200) {
		t.Fatalf("size: %v", m.Bounds().Size())
	}
	checkCorners(t, m, [4]color.RGBA{blue, red, yellow, green})
}

func TestAnimatedGIFGivesItsFirstFrame(t *testing.T) {
	frame := func(c color.Color) *image.Paletted {
		m := image.NewPaletted(image.Rect(0, 0, 64, 64), palette.Plan9)
		draw.Draw(m, m.Bounds(), image.NewUniform(c), image.Point{}, draw.Src)
		return m
	}
	var b bytes.Buffer
	if err := gif.EncodeAll(&b, &gif.GIF{Image: []*image.Paletted{frame(green), frame(red)}, Delay: []int{1, 1}}); err != nil {
		t.Fatal(err)
	}
	if m := prepared(t, b.Bytes()); !near(m.At(32, 32), green) {
		t.Fatalf("got %v", m.At(32, 32))
	}
}

// A 1x1 lossless WebP, its pixel opaque.
const tinyWebP = "UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=="

func TestWebPStillAndAnimated(t *testing.T) {
	still, err := base64.StdEncoding.DecodeString(tinyWebP)
	if err != nil {
		t.Fatal(err)
	}
	if s := prepared(t, still).Bounds().Size(); s != image.Pt(1, 1) {
		t.Fatalf("still: %v", s)
	}

	chunk := func(id string, data []byte) []byte {
		out := binary.LittleEndian.AppendUint32([]byte(id), uint32(len(data)))
		out = append(out, data...)
		if len(data)%2 == 1 {
			out = append(out, 0)
		}
		return out
	}
	head := make([]byte, 10)
	head[0] = 2 // animated
	head[4], head[7] = 9, 9
	body := chunk("VP8X", head)
	body = append(body, chunk("ANIM", make([]byte, 6))...)
	body = append(body, chunk("ANMF", append(make([]byte, 16), still[12:]...))...)
	animated := binary.LittleEndian.AppendUint32([]byte("RIFF"), uint32(len(body)+4))
	animated = append(append(animated, "WEBP"...), body...)
	if s := prepared(t, animated).Bounds().Size(); s != image.Pt(1, 1) {
		t.Fatalf("animated: %v", s)
	}
}

func TestDeclaredSizeIsRefusedBeforeAnyPixelIsRead(t *testing.T) {
	// A header alone: were the pixels read, this would be unreadable instead.
	header := binary.BigEndian.AppendUint32(nil, 10000)
	header = binary.BigEndian.AppendUint32(header, 5001)
	huge := append([]byte("\x89PNG\r\n\x1a\n"), pngChunk("IHDR", append(header, 8, 2, 0, 0, 0))...)
	if _, err := Prepare(t.Context(), append(huge, pngChunk("IDAT", nil)...)); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("50,010,000 pixels: %v", err)
	}
	if 8064*6048 > MaxPixels {
		t.Fatal("the cap refuses an iPhone's 48 megapixel photo")
	}
	if _, err := Prepare(t.Context(), append(encodePNG(t, quarters(8, 8)), make([]byte, MaxFileBytes)...)); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("file over the limit: %v", err)
	}
}

func TestUnreadablePicturesAreRefused(t *testing.T) {
	whole := encodeJPEG(t, quarters(400, 400), 6)
	for name, data := range map[string][]byte{
		"empty":     nil,
		"text":      []byte("Milk, eggs, bread"),
		"cut short": whole[:len(whole)/2],
		"only exif": whole[:80],
		"bare webp": []byte("RIFF\x04\x00\x00\x00WEBP"),
		"avif":      []byte("\x00\x00\x00\x1cftypavif\x00\x00\x00\x00mif1miafavif"),
	} {
		if out, err := Prepare(t.Context(), data); !errors.Is(err, ErrUnreadable) || out != nil {
			t.Errorf("%s: %d bytes, %v", name, len(out), err)
		}
	}
}

func TestStoppedRequestPreparesNothing(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := Prepare(ctx, encodePNG(t, quarters(8, 8))); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestIsReadableKindGoesByTheBytesOfTheKindsPrepareReads(t *testing.T) {
	for data, want := range map[string]bool{
		string(encodeJPEG(t, quarters(8, 8), 0)):           true,
		string(encodePNG(t, quarters(8, 8))):               true,
		"GIF89a":                                           true,
		"RIFF\x00\x00\x00\x00WEBPVP8 ":                     true,
		"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic": true,
		"II*\x00\x08\x00\x00\x00":                          false, // TIFF
		"just text":                                        false,
		"":                                                 false,
	} {
		if got := IsReadableKind([]byte(data)); got != want {
			t.Errorf("%.12q: %v", data, got)
		}
	}
}

func TestLooksFindsAPictureByNameTypeOrBytes(t *testing.T) {
	photo := encodeJPEG(t, quarters(8, 8), 0)
	heic := []byte("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic")
	for _, tc := range []struct {
		name, kind string
		data       []byte
		want       bool
	}{
		{"IMG_1.HEIC", "", []byte("just text"), true},
		{"a.heif", "application/octet-stream", nil, true},
		{"noname", "image/jpeg", nil, true},
		{"noname", "IMAGE/HEIC", nil, true},
		{"scan.tiff", "", nil, true},
		{"photo.txt", "text/plain", photo, true},
		{"photo", "", heic, true},
		{"notes.txt", "text/plain", []byte("just text"), false},
		{"report.pdf", "application/pdf", []byte("%PDF-1.4"), false},
		{"logo.svg", "image/svg+xml", []byte("<svg/>"), false},
		{"logo.svg", "image/jpeg", nil, true},
		{"logo.svg", "image/svg+xml", []byte("\xff\xd8\xff\xe0"), true},
	} {
		if got := Looks(tc.name, tc.kind, tc.data); got != tc.want {
			t.Errorf("%s (%s): %v", tc.name, tc.kind, got)
		}
	}
}
