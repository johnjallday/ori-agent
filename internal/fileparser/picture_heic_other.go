//go:build !darwin || !cgo

package fileparser

import "image"

const nativeHEIC = false

func drawHEIC([]byte, *image.RGBA) (int, int, error) { return 0, 0, ErrHEICUnavailable }
