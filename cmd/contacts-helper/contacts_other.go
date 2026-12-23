//go:build !darwin || !cgo

package main

import (
	"runtime"

	"github.com/johnjallday/ori-agent/internal/maccontacts"
)

// newStore reports "unsupported" wherever the contacts framework cannot be
// linked: another platform, or a Mac build made with cgo switched off.
func newStore() maccontacts.Store {
	if runtime.GOOS == "darwin" {
		return maccontacts.UnsupportedStore{Reason: maccontacts.ReasonNoFramework}
	}
	return maccontacts.UnsupportedStore{Reason: maccontacts.ReasonNotMac}
}
