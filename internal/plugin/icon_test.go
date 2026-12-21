package plugin

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"errors"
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

func TestInstalledIconFollowsCommittedGeneration(t *testing.T) {
	root, store := makeClaudeBundle(t), t.TempDir()
	reg := &fakeRegistrar{}
	manager := NewManager(reg, store, "")
	file := filepath.Join(root, "icon.png")
	original := testIcon(t, 256, 170)
	writeFile(t, file, original)
	preview, err := manager.Preview(root, "")
	if err != nil || preview.IconPNG == "" {
		t.Fatalf("preview: %v", err)
	}
	accept := func(want TrustReport) ConfirmFunc {
		return func(got TrustReport) bool { return got.Fingerprint == want.Fingerprint }
	}
	installed, err := manager.Install(root, "", accept(preview))
	if err != nil {
		t.Fatal(err)
	}
	check := func(want string) {
		t.Helper()
		list, err := NewManager(reg, store, "").List()
		if err != nil || len(list) != 1 || list[0].IconPNG != want {
			t.Fatalf("wrong snapshot after restart: %v", err)
		}
	}
	updated := testIcon(t, 256, 23)
	writeFile(t, file, updated)
	candidate, changed, err := manager.UpdatePreview(preview.Name)
	if err != nil || !changed || candidate.IconPNG == "" || candidate.IconPNG == preview.IconPNG {
		t.Fatalf("icon-only update needs its own review: %v", err)
	}
	check(preview.IconPNG)
	if _, err = manager.Update(preview.Name, func(TrustReport) bool { return false }); !errors.Is(err, ErrInstallDeclined) {
		t.Fatalf("decline: %v", err)
	}
	check(preview.IconPNG)
	writeFile(t, file, original)
	if _, err = manager.Update(preview.Name, accept(candidate)); !errors.Is(err, ErrInstallDeclined) {
		t.Fatalf("accepted stale review: %v", err)
	}
	writeFile(t, file, updated)
	replaced, err := manager.Update(preview.Name, accept(candidate))
	if err != nil {
		t.Fatal(err)
	}
	if replaced.ComponentFingerprint != installed.ComponentFingerprint || replaced.EvidenceGeneration() != installed.EvidenceGeneration() {
		t.Fatal("changing artwork alone invalidated the project's runtime owner")
	}
	check(candidate.IconPNG)
	other := makeClaudeBundle(t)
	writeFile(t, filepath.Join(other, "icon.png"), "invalid")
	writeFile(t, filepath.Join(other, ".mcp.json"), `{"ori-reaper":{"command":"/usr/bin/true"},"fails":{"command":"/usr/bin/true"}}`)
	replacement, changed, err := manager.PreviewReplacement(preview.Name, other, FormatClaude)
	if err != nil || !changed || replacement.IconPNG != "" {
		t.Fatalf("replacement should remove the icon: %v", err)
	}
	reg.failOn = "reaper/fails"
	if _, err = manager.UpdateFromSource(preview.Name, other, FormatClaude, accept(replacement)); err == nil {
		t.Fatal("expected registration failure")
	}
	check(candidate.IconPNG)
	reg.failOn = ""
	if _, err = manager.UpdateFromSource(preview.Name, other, FormatClaude, accept(replacement)); err != nil {
		t.Fatal(err)
	}
	check("")
	if err = manager.Uninstall(preview.Name); err != nil {
		t.Fatal(err)
	}
	if list, err := manager.List(); err != nil || len(list) != 0 {
		t.Fatalf("uninstall: %v", err)
	}
}

func TestIconReviewBindsManifestIdentity(t *testing.T) {
	root := makeClaudeBundle(t)
	writeFile(t, filepath.Join(root, "icon.png"), testIcon(t, 256, 1))
	m := NewManager(&fakeRegistrar{}, t.TempDir(), "")
	before, err := m.Preview(root, "")
	if err != nil {
		t.Fatal(err)
	}
	for _, manifest := range []string{
		`{"name":"other","version":"0.1.0"}`,
		`{"name":"reaper","version":"0.2.0"}`,
		`{"name":"reaper","version":"0.1.0","author":{"name":"other"}}`,
	} {
		writeFile(t, filepath.Join(root, ".claude-plugin", "plugin.json"), manifest)
		if _, err := m.Install(root, "", func(r TrustReport) bool { return r.Fingerprint == before.Fingerprint }); !errors.Is(err, ErrInstallDeclined) {
			t.Fatalf("stale confirmation for %s: %v", manifest, err)
		}
	}
}

func TestDuplicateInstallKeepsSurfaceOwnerAndIcon(t *testing.T) {
	m := NewManager(&fakeRegistrar{}, t.TempDir(), "")
	if err := m.store.Put(InstalledPlugin{Name: "reaper", IconPNG: "original", WorkspaceSurfaces: &SurfaceContribution{}}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Install(makeClaudeBundle(t), "", nil); !errors.Is(err, ErrAlreadyInstalled) {
		t.Fatalf("duplicate install: %v", err)
	}
	if record, ok, err := m.store.Get("reaper"); err != nil || !ok || record.IconPNG != "original" || record.WorkspaceSurfaces == nil {
		t.Fatal("duplicate install lost the old owner")
	}
}

func TestInstalledSnapshotsPublishedByRename(t *testing.T) {
	store := NewStore(t.TempDir())
	if err := store.Put(InstalledPlugin{Name: "one", IconPNG: "original"}); err != nil {
		t.Fatal(err)
	}
	old, err := os.Stat(store.path)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Put(InstalledPlugin{Name: "one", IconPNG: "new"}); err != nil {
		t.Fatal(err)
	}
	if current, err := os.Stat(store.path); err != nil || os.SameFile(old, current) {
		t.Fatal("the existing registry was overwritten in place")
	}
}

func TestLegacyPluginGainingIconNeedsReview(t *testing.T) {
	root := makeClaudeBundle(t)
	m := NewManager(&fakeRegistrar{}, t.TempDir(), "")
	legacy, err := m.Install(root, "", func(TrustReport) bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	legacy.ComponentFingerprint = ""
	if err := m.store.Put(legacy); err != nil {
		t.Fatal(err)
	}
	if _, changed, err := m.UpdatePreview(legacy.Name); err != nil || changed {
		t.Fatalf("unchanged legacy record: changed=%v err=%v", changed, err)
	}
	writeFile(t, filepath.Join(root, "icon.png"), testIcon(t, 256, 42))
	if r, changed, err := m.UpdatePreview(legacy.Name); err != nil || !changed || r.IconPNG == "" {
		t.Fatalf("legacy icon update skipped review: changed=%v err=%v", changed, err)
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
	for _, bad := range []string{`42`, `null`, `""`, `"https://example.org/icon.png"`} {
		writeFile(t, manifest, `{"name":"album","interface":{"logo":`+bad+`}}`)
		if r, err := m.Preview(root, FormatCodex); err != nil || r.IconPNG != "" {
			t.Errorf("bad optional logo %s should show the fallback: %v", bad, err)
		}
	}
}
