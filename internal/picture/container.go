package picture

import (
	"bytes"
	"encoding/binary"
)

// orientation finds the Exif orientation a JPEG, PNG or WebP carries: 1 to 8,
// or 1 when there is none or it cannot be read.
func orientation(data []byte) int {
	switch {
	case bytes.HasPrefix(data, []byte("\xff\xd8")):
		return exifOrientation(jpegExif(data))
	case bytes.HasPrefix(data, []byte("\x89PNG\r\n\x1a\n")):
		return exifOrientation(pngExif(data))
	case isWebP(data):
		for _, c := range webpChunks(data[12:]) {
			if c.id == "EXIF" {
				return exifOrientation(c.data)
			}
		}
	}
	return 1
}

func jpegExif(data []byte) []byte {
	for at := 2; at+4 <= len(data) && data[at] == 0xff; {
		marker := data[at+1]
		if marker == 0xff { // fill byte
			at++
			continue
		}
		if marker == 0xda || marker == 0xd9 { // the pixels, or the end
			return nil
		}
		size := int(binary.BigEndian.Uint16(data[at+2:]))
		if size < 2 || at+2+size > len(data) {
			return nil
		}
		if body := data[at+4 : at+2+size]; marker == 0xe1 && bytes.HasPrefix(body, []byte("Exif\x00\x00")) {
			return body
		}
		at += 2 + size
	}
	return nil
}

func pngExif(data []byte) []byte {
	for at := 8; at+12 <= len(data); {
		size := uint64(binary.BigEndian.Uint32(data[at:]))
		if size > uint64(len(data)-at-12) {
			return nil
		}
		if string(data[at+4:at+8]) == "eXIf" {
			return data[at+8 : at+8+int(size)] // #nosec G115 -- bounded by len(data) above
		}
		at += 12 + int(size) // #nosec G115 -- bounded by len(data) above
	}
	return nil
}

// exifOrientation reads tag 0x0112 of the first directory of a TIFF header.
func exifOrientation(tiff []byte) int {
	tiff = bytes.TrimPrefix(tiff, []byte("Exif\x00\x00"))
	if len(tiff) < 8 {
		return 1
	}
	var order binary.ByteOrder
	switch string(tiff[:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return 1
	}
	start := uint64(order.Uint32(tiff[4:]))
	if start+2 > uint64(len(tiff)) {
		return 1
	}
	entries := tiff[start+2:]
	for range order.Uint16(tiff[start:]) {
		if len(entries) < 12 {
			return 1
		}
		if order.Uint16(entries) == 0x0112 {
			if v := order.Uint16(entries[8:]); v >= 1 && v <= 8 {
				return int(v)
			}
			return 1
		}
		entries = entries[12:]
	}
	return 1
}

type webpChunk struct {
	id   string
	data []byte
}

func isWebP(data []byte) bool {
	return len(data) >= 12 && string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP"
}

func webpChunks(data []byte) []webpChunk {
	var chunks []webpChunk
	for len(data) >= 8 {
		size := uint64(binary.LittleEndian.Uint32(data[4:]))
		if size > uint64(len(data)-8) {
			break
		}
		chunks = append(chunks, webpChunk{string(data[:4]), data[8 : 8+size]})
		data = data[min(8+size+size&1, uint64(len(data))):]
	}
	return chunks
}

// firstWebPFrame returns an animated WebP's first frame as a still WebP, which
// is all the decoder takes. Any other data comes back as it is.
func firstWebPFrame(data []byte) []byte {
	if !isWebP(data) {
		return data
	}
	for _, c := range webpChunks(data[12:]) {
		if c.id != "ANMF" || len(c.data) < 16 {
			continue
		}
		var body []byte
		add := func(id string, data []byte) {
			body = append(body, id...)
			body = binary.LittleEndian.AppendUint32(body, uint32(len(data))) // #nosec G115 -- part of a file whose own sizes are 32-bit
			body = append(body, data...)
			if len(data)%2 == 1 {
				body = append(body, 0)
			}
		}
		// The frame's own size (bytes 6 to 11) becomes the picture's.
		header := make([]byte, 10)
		copy(header[4:], c.data[6:12])
		frame := webpChunks(c.data[16:])
		for _, part := range frame {
			if part.id == "ALPH" {
				header[0] = 0x10
			}
		}
		add("VP8X", header)
		for _, part := range frame {
			if part.id == "ALPH" || part.id == "VP8 " || part.id == "VP8L" {
				add(part.id, part.data)
			}
		}
		out := append([]byte("RIFF"), 0, 0, 0, 0)
		out = append(append(out, "WEBP"...), body...)
		binary.LittleEndian.PutUint32(out[4:], uint32(len(out)-8)) // #nosec G115 -- as above
		return out
	}
	return data
}
