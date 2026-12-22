//go:build !darwin || !cgo

package picture

import (
	"errors"
	"testing"
)

func TestHEICIsRefusedWhereItCannotBeDecoded(t *testing.T) {
	heic := []byte("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic")
	if out, err := Prepare(t.Context(), heic); !errors.Is(err, ErrHEICUnavailable) || out != nil {
		t.Fatalf("%d bytes, %v", len(out), err)
	}
}
