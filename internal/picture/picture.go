// Package picture makes the copy of a picture that Ori sends to a model: upright,
// at most Edge pixels on its longest side, JPEG, and carrying nothing but its
// pixels. Tile makes the smaller copy that Saved shows on a tile. Bytes in, bytes
// out: it writes nothing to disk and knows nothing of where the picture came from
// or where the copy goes.
package picture

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"image"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"path/filepath"
	"strings"

	_ "golang.org/x/image/webp"

	"github.com/johnjallday/ori-agent/internal/fileparser"
)

const (
	// MimeType is the type of every prepared copy.
	MimeType = "image/jpeg"
	// Edge is the longest side of a prepared copy.
	Edge = fileparser.PictureEdge
	// MaxPixels is the most a picture may declare. It lets an iPhone's 12, 24
	// and 48 megapixel photos through.
	MaxPixels = fileparser.PictureMaxPixels
	// MaxFileBytes is the largest picture file read.
	MaxFileBytes = fileparser.PictureFileBytes
)

// The three refusals Prepare returns, besides a done context's own error.
var (
	// ErrUnreadable is a file that is not a picture Ori can read.
	ErrUnreadable = errors.New("not a picture Ori can read")
	// ErrUnfinished is a decoder that was stopped before it had an answer. The
	// same picture may well be read next time.
	ErrUnfinished = errors.New("the picture could not be read to the end")
	// ErrTooLarge is a picture over MaxPixels or MaxFileBytes.
	ErrTooLarge = errors.New("picture is too large")
	// ErrHEICUnavailable is a HEIC picture on a system that cannot decode it.
	ErrHEICUnavailable = errors.New("HEIC pictures can only be read on a Mac")
)

// One picture is decoded at a time: a picture near the cap needs a few hundred
// megabytes while it is open, whatever the size of its file.
var slot = make(chan struct{}, 1)

// Prepare returns the copy of a picture that may be sent to a model. The kind is
// read from the bytes, and a picture that declares too many pixels is refused
// before any of them is read.
func Prepare(ctx context.Context, data []byte) ([]byte, error) {
	select {
	case slot <- struct{}{}:
		defer func() { <-slot }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if isHEIC(data) {
		return prepareHEIC(ctx, data)
	}
	return prepareCommon(data)
}

func prepareHEIC(ctx context.Context, data []byte) ([]byte, error) {
	out, err := fileparser.DecodeHEIC(ctx, data)
	switch {
	case err == nil:
		return out, nil
	case ctx.Err() != nil:
		return nil, ctx.Err()
	case errors.Is(err, fileparser.ErrPictureTooLarge):
		return nil, ErrTooLarge
	case errors.Is(err, fileparser.ErrHEICUnavailable):
		return nil, ErrHEICUnavailable
	case errors.Is(err, fileparser.ErrPictureUnfinished):
		return nil, ErrUnfinished
	}
	return nil, ErrUnreadable
}

func prepareCommon(data []byte) (out []byte, err error) {
	// Untrusted bytes: a decoder's panic is an unreadable picture.
	defer func() {
		if recover() != nil {
			out, err = nil, ErrUnreadable
		}
	}()
	img, turn, err := decode(data, MaxPixels)
	if err != nil {
		return nil, err
	}
	var b bytes.Buffer
	if err := jpeg.Encode(&b, upright(shrink(img, Edge), turn), &jpeg.Options{Quality: fileparser.PictureQuality}); err != nil {
		return nil, ErrUnreadable
	}
	return b.Bytes(), nil
}

// decode reads the first frame of a JPEG, PNG, GIF or WebP, and how it is to be
// turned. What the picture declares is checked before any pixel is read. The
// caller holds the slot, and takes a panic for an unreadable picture.
func decode(data []byte, maxPixels int) (image.Image, int, error) {
	turn := orientation(data)
	still := firstWebPFrame(data)
	c, kind, err := image.DecodeConfig(bytes.NewReader(still))
	if err != nil || c.Width < 1 || c.Height < 1 {
		return nil, 0, ErrUnreadable
	}
	switch kind {
	case "jpeg", "png", "gif", "webp":
	default: // a decoder some other package registered
		return nil, 0, ErrUnreadable
	}
	if len(data) > MaxFileBytes || c.Width > maxPixels/c.Height {
		return nil, 0, ErrTooLarge
	}
	img, _, err := image.Decode(bytes.NewReader(still))
	if err != nil {
		return nil, 0, ErrUnreadable
	}
	return img, turn, nil
}

// Looks reports whether a file is, or presents itself as, a picture: by its
// bytes, its name or its declared type. It decides only that the file must be
// prepared or refused as a picture, never what kind it is.
func Looks(name, declaredType string, data []byte) bool {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".heic", ".heif", ".jpg", ".jpeg", ".png", ".gif", ".webp",
		".avif", ".bmp", ".tif", ".tiff": // pictures Prepare refuses
		return true
	}
	declaredType = strings.ToLower(strings.TrimSpace(declaredType))
	if strings.HasPrefix(declaredType, "image/") && !strings.HasPrefix(declaredType, "image/svg") {
		return true
	}
	return IsReadableKind(data)
}

// IsReadableKind reports whether a file starts like one of the kinds Prepare
// reads. The file may still be refused: damaged, too large, or a HEIC on a
// system that cannot decode it.
func IsReadableKind(data []byte) bool {
	return isHEIC(data) || isWebP(data) ||
		bytes.HasPrefix(data, []byte("\xff\xd8\xff")) ||
		bytes.HasPrefix(data, []byte("\x89PNG\r\n\x1a\n")) ||
		bytes.HasPrefix(data, []byte("GIF87a")) || bytes.HasPrefix(data, []byte("GIF89a"))
}

// isHEIC reads the brands of an ISO media file's first box. AVIF shares the
// container and is not HEIC.
func isHEIC(data []byte) bool {
	if len(data) < 16 || string(data[4:8]) != "ftyp" {
		return false
	}
	end := min(int(binary.BigEndian.Uint32(data)), len(data), 256)
	generic := false
	for at := 8; at+4 <= end; at += 4 {
		if at == 12 { // the minor version, not a brand
			continue
		}
		switch string(data[at : at+4]) {
		case "heic", "heix", "heim", "heis", "hevc", "hevx":
			return true
		case "avif", "avis":
			return false
		case "mif1", "msf1":
			generic = true
		}
	}
	return generic
}
