package plugin

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

func testIcon(t *testing.T, width int, red uint8) string {
	t.Helper()
	im := image.NewNRGBA(image.Rect(0, 0, width, 256))
	draw.Draw(im, im.Bounds().Inset(8), image.NewUniform(color.NRGBA{R: red, A: 255}), image.Point{}, draw.Src)
	var data bytes.Buffer
	if err := png.Encode(&data, im); err != nil {
		t.Fatal(err)
	}
	return data.String()
}

func TestPluginIconReview(t *testing.T) {
	root := makeClaudeBundle(t)
	reg := &fakeRegistrar{}
	m := NewManager(reg, t.TempDir(), "")
	preview := func() TrustReport {
		t.Helper()
		r, err := m.Preview(root, "")
		if err != nil || r.Name != "reaper" || len(r.MCPCommands) != 1 {
			t.Fatalf("preview: %v %v", r, err)
		}
		return r
	}
	legacy := preview()
	valid := testIcon(t, 256, 170)
	file := filepath.Join(root, "icon.png")
	writeFile(t, file, valid)
	shown := preview()
	data, err := base64.StdEncoding.DecodeString(shown.IconPNG)
	if err != nil || shown.Fingerprint == legacy.Fingerprint {
		t.Fatalf("unbound preview: %v", err)
	}
	thumb, err := png.Decode(bytes.NewReader(data))
	if err != nil || thumb.Bounds().Dx() != 64 || thumb.Bounds().Dy() != 64 {
		t.Fatalf("expected small re-encoded PNG: %v", err)
	}
	// A valid APNG control chunk would be silently ignored by image/png.
	chunk := []byte("\x00\x00\x00\x08acTL\x00\x00\x00\x02\x00\x00\x00\x00")
	chunk = binary.BigEndian.AppendUint32(chunk, crc32.ChecksumIEEE(chunk[4:]))
	for name, bad := range map[string]string{
		"malformed": "<svg/>", "oversize": string(make([]byte, maxIconBytes+1)),
		"wrong size": testIcon(t, 257, 0), "truncated": valid[:len(valid)-12],
		"trailing": valid + "!", "animated": valid[:33] + string(chunk) + valid[33:],
	} {
		t.Run(name, func(t *testing.T) {
			writeFile(t, file, bad)
			if r := preview(); r.IconPNG != "" || r.Fingerprint != legacy.Fingerprint {
				t.Fatal("invalid art changed legacy review")
			}
		})
	}
	if list, err := m.List(); err != nil || len(list) != 0 {
		t.Fatalf("preview installed a plugin: %v", err)
	}
}

func TestPluginIconOnlyUsesSelectedPackage(t *testing.T) {
	root := t.TempDir()
	valid := testIcon(t, 256, 100)
	writeFile(t, filepath.Join(root, "icon.png"), testIcon(t, 256, 200))
	writeFile(t, filepath.Join(root, "assets", "note.png"), valid)
	outside := filepath.Join(t.TempDir(), "note.png")
	writeFile(t, outside, valid)
	for path, target := range map[string]string{"link.png": outside, "linked": filepath.Dir(outside)} {
		if err := os.Symlink(target, filepath.Join(root, path)); err != nil {
			t.Fatal(err)
		}
	}
	for _, path := range []string{outside, "../note.png", "assets/../icon.png", "file:icon.png", "https://example.org/icon.png", `assets\note.png`, "link.png", "linked/note.png", "missing.png"} {
		if got := readPackageIcon(root, path); got.png != "" {
			t.Errorf("accepted %q", path)
		}
	}
	manifest := filepath.Join(root, ".codex-plugin", "plugin.json")
	writeFile(t, manifest, `{"name":"album","author":{"name":"DJ"},"interface":{"logo":"./assets/note.png"}}`)
	m := NewManager(nil, t.TempDir(), "")
	r, err := m.Preview(root, FormatCodex)
	if err != nil || r.Author != "DJ" || r.IconPNG == "" || r.IconPNG != readPackageIcon(root, "assets/note.png").png || r.IconPNG == readPackageIcon(root, "").png {
		t.Fatalf("explicit local logo did not take precedence: %v", err)
	}
	writeFile(t, manifest, `{"name":"album","interface":{"logo":42}}`)
	if _, err := m.Preview(root, FormatCodex); err != nil {
		t.Fatalf("bad optional logo blocked preview: %v", err)
	}
}
