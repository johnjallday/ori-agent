//go:build darwin && cgo

package picture

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/fileparser"
)

// largePhoto gives a test of a phone-sized photo a minute for each worker. The
// worker here is this test binary, on a machine that is testing other packages
// too, so Ori's four seconds would time the machine. A small picture keeps them.
func largePhoto(t *testing.T) { fileparser.LengthenHEICWall(t, time.Minute) }

// encodeHEIC has macOS make the HEIC, so no photo is kept in the repository.
func encodeHEIC(t *testing.T, m image.Image, turn int) []byte {
	t.Helper()
	dir := t.TempDir()
	from, to := filepath.Join(dir, "a.jpg"), filepath.Join(dir, "a.heic")
	if err := os.WriteFile(from, encodeJPEG(t, m, turn), 0o600); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("/usr/bin/sips", "-s", "format", "heic", from, "--out", to).CombinedOutput(); err != nil {
		t.Skipf("this Mac cannot make a HEIC: %v: %s", err, out)
	}
	data, err := os.ReadFile(to)
	if err != nil {
		t.Skipf("this Mac cannot make a HEIC: %v", err)
	}
	if !isHEIC(data) {
		t.Fatalf("sips made something else: %q", data[:16])
	}
	return data
}

func TestHEICCopyIsUprightSmallAndCarriesNoLocation(t *testing.T) {
	largePhoto(t)
	stored := encodeHEIC(t, quarters(4032, 3024), 6)
	if !bytes.Contains(stored, []byte(gpsMark)) {
		t.Fatal("the fixture carries no location")
	}
	m := prepared(t, stored)
	if m.Bounds().Size() != image.Pt(Edge*3/4, Edge) {
		t.Fatalf("size: %v", m.Bounds().Size())
	}
	checkCorners(t, m, [4]color.RGBA{blue, red, yellow, green})
}

func TestSmallHEICKeepsItsSize(t *testing.T) {
	if s := prepared(t, encodeHEIC(t, quarters(640, 480), 0)).Bounds().Size(); s != image.Pt(640, 480) {
		t.Fatalf("size: %v", s)
	}
}

func TestLargestIPhonePhotoPassesAndALargerOneIsNamedTooLarge(t *testing.T) {
	if testing.Short() {
		t.Skip("makes two very large pictures")
	}
	largePhoto(t)
	if s := prepared(t, encodeHEIC(t, quarters(8064, 6048), 0)).Bounds().Size(); s != image.Pt(Edge, Edge*3/4) {
		t.Fatalf("48 megapixels: %v", s)
	}
	if _, err := Prepare(t.Context(), encodeHEIC(t, quarters(9000, 6700), 0)); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("60 megapixels: %v", err)
	}
}

func TestDamagedHEICIsUnreadable(t *testing.T) {
	whole := encodeHEIC(t, quarters(640, 480), 0)
	for _, data := range [][]byte{whole[:24], whole[:len(whole)/3]} {
		if _, err := Prepare(t.Context(), data); !errors.Is(err, ErrUnreadable) {
			t.Errorf("%d bytes: %v", len(data), err)
		}
	}
}
