//go:build darwin && cgo

package main

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/maccontacts"
)

// This compiles and links the framework file, and reads one constant of the
// framework's. It touches no address book and asks for nothing.
func TestTheLabelIsTheFrameworksOwn(t *testing.T) {
	if got := mobileLabel(); got != maccontacts.LabelMobile {
		t.Fatalf("the framework calls it %q", got)
	}
}
