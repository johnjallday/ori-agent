//go:build !darwin || !cgo

package main

import (
	"runtime"

	"github.com/johnjallday/ori-agent/internal/maccalendar"
)

// newStore reports "unsupported" wherever the calendar framework cannot be
// linked: another platform, or a Mac build made with cgo switched off.
func newStore() maccalendar.Store {
	if runtime.GOOS == "darwin" {
		return maccalendar.UnsupportedStore{Reason: maccalendar.ReasonNoEventKit}
	}
	return maccalendar.UnsupportedStore{Reason: maccalendar.ReasonNotMac}
}
