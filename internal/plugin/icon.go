package plugin

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"image"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/image/draw"
)

const maxIconBytes = 128 << 10

// Keep the reviewed identity independent of the thumbnail encoder. Neither the
// original file nor its path is a browser resource. A missing or invalid icon
// is equivalent to no icon, never an installation error.
type packageIcon struct {
	png    string
	digest string
}

func readPackageIcon(root, logo string) packageIcon {
	if logo == "" {
		logo = "icon.png"
	}
	name := strings.TrimPrefix(logo, "./")
	if len(name) > 512 || !strings.HasSuffix(name, ".png") || strings.Contains(name, ":") || !filepath.IsLocal(name) {
		return packageIcon{}
	}
	// Pin the directory identity before validating the relative path. Neither
	// a root swap nor a different file at the checked name may supply bytes.
	before, err := os.Lstat(root) // #nosec G304 -- selected package root, not the logo path
	if err != nil || !before.IsDir() {
		return packageIcon{}
	}
	if _, err := containedPluginComponent(root, name, false); err != nil {
		return packageIcon{}
	}
	dir, err := os.OpenRoot(root)
	if err != nil {
		return packageIcon{}
	}
	defer func() { _ = dir.Close() }()
	opened, err := dir.Stat(".")
	if err != nil || !os.SameFile(before, opened) {
		return packageIcon{}
	}
	checked, err := dir.Lstat(name)
	if err != nil || !checked.Mode().IsRegular() || checked.Size() > maxIconBytes {
		return packageIcon{}
	}
	file, err := dir.OpenFile(name, iconOpenFlags, 0)
	if err != nil {
		return packageIcon{}
	}
	defer func() { _ = file.Close() }()
	info, err := file.Stat()
	if err != nil || !os.SameFile(checked, info) || !info.Mode().IsRegular() || info.Size() > maxIconBytes {
		return packageIcon{}
	}
	data, err := io.ReadAll(io.LimitReader(file, maxIconBytes+1))
	if err != nil || len(data) > maxIconBytes {
		return packageIcon{}
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width != 256 || cfg.Height != 256 || !staticPNG(data) {
		return packageIcon{}
	}
	r := bytes.NewReader(data)
	src, err := png.Decode(r)
	if err != nil || r.Len() != 0 {
		return packageIcon{}
	}
	// Bound registry and disclosure sizes and strip all ancillary data.
	thumb := image.NewRGBA(image.Rect(0, 0, 64, 64))
	draw.BiLinear.Scale(thumb, thumb.Bounds(), src, src.Bounds(), draw.Src, nil)
	var out bytes.Buffer
	if png.Encode(&out, thumb) != nil {
		return packageIcon{}
	}
	digest := sha256.Sum256(data)
	return packageIcon{png: base64.StdEncoding.EncodeToString(out.Bytes()), digest: hex.EncodeToString(digest[:])}
}

// image/png ignores animation chunks. Check chunk types, not compressed pixels.
func staticPNG(data []byte) bool {
	for chunks := data[8:]; len(chunks) >= 12; {
		size := binary.BigEndian.Uint32(chunks)
		if uint64(size) > uint64(len(chunks)-12) {
			return false
		}
		switch string(chunks[4:8]) {
		case "acTL", "fcTL", "fdAT":
			return false
		case "IEND":
			return len(chunks) == 12
		}
		chunks = chunks[12+size:]
	}
	return false
}
